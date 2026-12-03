import { existsSync, linkSync, mkdirSync, readdirSync, statSync, copyFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// 派生资产以 /pages/** 与 /covers/** 的绝对路径发布，与 readable.json / coverUrl 保持一致。
const from = "media";
const to = "dist";
if (!existsSync(from)) {
  console.log("no media directory, skipping");
  process.exit(0);
}

let linked = 0;
let copied = 0;

const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const source = join(dir, name);
    const target = join(to, relative(from, source));
    if (statSync(source).isDirectory()) {
      mkdirSync(target, { recursive: true });
      walk(source);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    try {
      linkSync(source, target);
      linked += 1;
    } catch {
      copyFileSync(source, target);
      copied += 1;
    }
  }
};

walk(from);
console.log(`media: ${linked} linked, ${copied} copied`);
