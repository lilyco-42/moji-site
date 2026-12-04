// 墨页收件 Worker：把投递到 inbox@lilyco42.top 的邮件存进 R2（元数据 + 纯文本正文 + 原文），
// 供站点「收件箱」页做端到端验收，同时保留向 163 邮箱的转发。
// 注意：本文件刻意不使用带转义的正则字面量，全部按行/字符手工解析，便于跨环境搬运。
const MAX_RAW = 256 * 1024;
const MAX_TEXT = 32 * 1024;

function splitHeadBody(raw) {
  const crlf = raw.indexOf('\r\n\r\n');
  if (crlf >= 0) return [raw.slice(0, crlf), raw.slice(crlf + 4)];
  const lf = raw.indexOf('\n\n');
  if (lf >= 0) return [raw.slice(0, lf), raw.slice(lf + 2)];
  return [raw, ''];
}

// 把邮件头解析成小写键的映射，续行（以空格或制表符开头）折叠进上一行。
function parseHeaders(block) {
  const map = {};
  const rawLines = block.split('\n');
  let current = null;
  for (const rawLine of rawLines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      if (current) break;
      continue;
    }
    if ((line[0] === ' ' || line[0] === '\t') && current) {
      map[current] = map[current] + ' ' + line.trim();
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    current = line.slice(0, colon).trim().toLowerCase();
    map[current] = line.slice(colon + 1).trim();
  }
  return map;
}

// RFC 2047 编码词解码：=?charset?B|Q?text?=
function decodeWords(value) {
  if (!value || value.indexOf('=?') < 0) return value || '';
  let output = '';
  let index = 0;
  while (index < value.length) {
    const start = value.indexOf('=?', index);
    if (start < 0) {
      output += value.slice(index);
      break;
    }
    output += value.slice(index, start);
    const charsetEnd = value.indexOf('?', start + 2);
    const encEnd = charsetEnd < 0 ? -1 : value.indexOf('?', charsetEnd + 1);
    const textEnd = encEnd < 0 ? -1 : value.indexOf('?=', encEnd + 1);
    if (charsetEnd < 0 || encEnd < 0 || textEnd < 0) {
      output += value.slice(start);
      break;
    }
    const charset = value.slice(start + 2, charsetEnd);
    const encoding = value.slice(charsetEnd + 1, encEnd).toUpperCase();
    const text = value.slice(encEnd + 1, textEnd);
    try {
      if (encoding === 'B') {
        const binary = atob(text);
        const bytes = Uint8Array.from(binary, (chunk) => chunk.charCodeAt(0));
        output += new TextDecoder(charset.toLowerCase()).decode(bytes);
      } else {
        const bytes = qpToBytes(text.replace(/_/g, ' '));
        output += new TextDecoder(charset.toLowerCase()).decode(bytes);
      }
    } catch {
      output += value.slice(start, textEnd + 2);
    }
    index = textEnd + 2;
  }
  return output;
}

function qpToBytes(text) {
  const bytes = [];
  const hex = '0123456789abcdef';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '=' && index + 2 < text.length) {
      const high = hex.indexOf(text[index + 1].toLowerCase());
      const low = hex.indexOf(text[index + 2].toLowerCase());
      if (high >= 0 && low >= 0) {
        bytes.push(high * 16 + low);
        index += 2;
        continue;
      }
    }
    bytes.push(char.charCodeAt(0) & 0xff);
  }
  return Uint8Array.from(bytes);
}

function decodeBody(body, encoding) {
  const kind = (encoding || '').toLowerCase();
  try {
    if (kind === 'base64') {
      const binary = atob(body.replace(/[\r\n]/g, ''));
      const bytes = Uint8Array.from(binary, (chunk) => chunk.charCodeAt(0));
      return new TextDecoder('utf-8').decode(bytes);
    }
    if (kind === 'quoted-printable') {
      const unfolded = body.split('=\r\n').join('').split('=\n').join('');
      return new TextDecoder('utf-8').decode(qpToBytes(unfolded));
    }
  } catch {
    return body;
  }
  return body;
}

function htmlToText(html) {
  let text = '';
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf('<', index);
    if (open < 0) {
      text += html.slice(index);
      break;
    }
    text += html.slice(index, open);
    const close = html.indexOf('>', open);
    if (close < 0) break;
    const tag = html.slice(open + 1, close).trim().toLowerCase();
    if (tag === 'br' || tag === 'br/' || tag === '/p' || tag === '/div' || tag === '/tr' || tag === '/li') text += '\n';
    index = close + 1;
  }
  return text
    .split('&nbsp;').join(' ')
    .split('&amp;').join('&')
    .split('&lt;').join('<')
    .split('&gt;').join('>')
    .split('&#39;').join(String.fromCharCode(39))
    .split('&quot;').join(String.fromCharCode(34));
}

function boundaryOf(contentType) {
  const marker = contentType.toLowerCase().indexOf('boundary=');
  if (marker < 0) return '';
  let value = contentType.slice(marker + 9).trim();
  if (value[0] === '"') {
    const end = value.indexOf('"', 1);
    return end > 0 ? value.slice(1, end) : '';
  }
  const semi = value.indexOf(';');
  if (semi >= 0) value = value.slice(0, semi);
  return value.trim();
}

function normalise(text) {
  const trimmed = text.split('\r\n').join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return trimmed.length > MAX_TEXT ? trimmed.slice(0, MAX_TEXT) + '\n…' : trimmed;
}

function extractText(raw) {
  const [head, body] = splitHeadBody(raw);
  const headers = parseHeaders(head);
  const contentType = headers['content-type'] || 'text/plain';
  if (contentType.toLowerCase().indexOf('multipart/') === 0) {
    const boundary = boundaryOf(contentType);
    if (!boundary) return normalise(decodeBody(body, headers['content-transfer-encoding']));
    const parts = body.split('--' + boundary);
    let plain = '';
    let html = '';
    for (const part of parts) {
      const [partHead, partBody] = splitHeadBody(part);
      if (!partBody) continue;
      const partHeaders = parseHeaders(partHead);
      const type = (partHeaders['content-type'] || '').toLowerCase();
      const decoded = decodeBody(partBody, partHeaders['content-transfer-encoding']);
      if (type.indexOf('text/plain') === 0 && !plain) plain = decoded;
      else if (type.indexOf('text/html') === 0 && !html) html = decoded;
    }
    if (plain.trim()) return normalise(plain);
    if (html.trim()) return normalise(htmlToText(html));
    return '';
  }
  const decoded = decodeBody(body, headers['content-transfer-encoding']);
  if (contentType.toLowerCase().indexOf('text/html') === 0) return normalise(htmlToText(decoded));
  return normalise(decoded);
}

export default {
  // HTTP 侧只暴露无状态的健康探针；收件列表仍由 Pages Function 的 /api/inbox 提供。
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/health" || url.pathname === "/") {
      return new Response(
        JSON.stringify({ ok: true, service: "moji-mail", routes: ["/health"] }),
        { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } },
      );
    }
    return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  },

  async email(message, env) {
    const raw = await new Response(message.raw).text();
    const [head] = splitHeadBody(raw);
    const headers = parseHeaders(head);
    const record = {
      from: message.from,
      to: message.to,
      subject: decodeWords(headers['subject'] || ''),
      received_at: Math.floor(Date.now() / 1000),
      size: raw.length,
      truncated: raw.length > MAX_RAW,
      text: extractText(raw),
      raw: raw.slice(0, MAX_RAW),
    };
    const key =
      'mail/inbox/' + String(1e14 - Date.now()).padStart(14, '0') + '-' + crypto.randomUUID().slice(0, 8) + '.json';
    await env.WISHES.put(key, JSON.stringify(record), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    try {
      await message.forward('m15178682641@163.com');
    } catch {
      // 转发失败不影响已落盘的收件记录
    }
  },
};