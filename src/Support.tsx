import { Handshake, Megaphone, MessageCircle } from "lucide-react";

export type SponsorPlacement = "home" | "work";

type SponsorCreative = {
  title: string;
  description: string;
  href: string;
  /** Optional curated asset served from this site, never a third-party pixel. */
  image?: string;
};

export const sponsorPlacements: Readonly<Partial<Record<SponsorPlacement, SponsorCreative>>> = {
  // Add individually reviewed placements here. Empty by default.
};

function httpsDestination(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    // An invalid destination disables this placement.
  }
}

function localSponsorImage(value?: string): string | undefined {
  // No query strings, path traversal, external hosts or protocol-relative URLs.
  return value && /^\/sponsors\/[\w-]+\.(?:avif|webp|png|jpe?g)$/i.test(value) ? value : undefined;
}

export function SponsorSlot({ placement }: { placement: SponsorPlacement }) {
  const creative = sponsorPlacements[placement];
  const href = creative && httpsDestination(creative.href);
  if (!creative || !href) return null;
  const image = localSponsorImage(creative.image);

  return (
    <aside className="my-6 w-full rounded-xl border border-white/10 px-4 py-3.5" aria-label="广告">
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-400">
        <Megaphone size={13} aria-hidden="true" /> 广告
      </span>
      <a className="mt-1.5 flex items-center gap-3 focus-visible:outline-ink-400"
        href={href} target="_blank" rel="sponsored noopener noreferrer" referrerPolicy="no-referrer">
        {image && <img className="h-12 w-12 shrink-0 rounded-lg object-cover" src={image}
          loading="lazy" decoding="async" width={48} height={48} alt="" />}
        <div className="min-w-0">
          <div className="break-words text-sm font-medium text-ink-100">{creative.title}</div>
          <div className="mt-0.5 break-words text-xs text-ink-400">{creative.description}</div>
        </div>
      </a>
    </aside>
  );
}

export function SupportView() {
  return (
    <div className="rise mx-auto w-full min-w-0 max-w-2xl px-4 pb-16 pt-8">
      <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-ink-100">
        <Handshake size={19} aria-hidden="true" /> 商务合作
      </h1>
      <p className="mt-1 text-sm leading-relaxed text-ink-400">
        墨页开放广告与内容合作。联系时请注明「墨页合作」，并附上项目名称和合作方式。
      </p>

      <section aria-labelledby="moji-business-contact" className="mt-6 rounded-xl border border-white/10 p-4">
        <h2 id="moji-business-contact" className="flex items-center gap-2 text-sm font-medium text-ink-100">
          <MessageCircle size={16} aria-hidden="true" /> 联系作者
        </h2>
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 text-[13px]">
          <dt className="text-ink-400">微信</dt>
          <dd className="select-all break-all text-ink-100">lilyco42</dd>
          <dt className="text-ink-400">QQ</dt>
          <dd className="select-all break-all text-ink-100">1957374829</dd>
          <dt className="text-ink-400">GitHub</dt>
          <dd>
            <a className="break-all text-ink-100 underline decoration-white/25 underline-offset-4 hover:decoration-white"
              href="https://github.com/lilyco-42" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">lilyco-42</a>
          </dd>
        </dl>
      </section>
    </div>
  );
}
