import { Band, Eyebrow } from "@/components/primitives/Band";
import { Surface } from "@/components/chat/Surface";
import { Thread } from "@/components/chat/Thread";
import { stocksScript } from "@/data/chats";

/**
 * Putting money to work: stocks and the research assistant that explains them.
 * Honest about status (coming soon), and no chain names in the copy.
 */
function Status({ children }: { children: string }) {
  return <span className="inline-flex rounded-full border border-rule px-3 py-1 text-[0.75rem] font-semibold text-ink-700">{children}</span>;
}

export function Stocks() {
  return (
    <Band id="stocks" tone="paper">
      <div className="max-w-[40rem]">
        <Eyebrow>Make it earn</Eyebrow>
        <h2 className="display-section mt-5 max-w-[20ch] font-display text-balance">
          Invest in stocks, <span className="accent">still in WhatsApp</span>.
        </h2>
        <p className="mt-5 max-w-[46ch] text-[1rem] leading-relaxed text-ink-700">
          Buy shares of companies you know with your naira balance. You see the exact cost first, and nothing is charged until you say yes.
        </p>
      </div>

      <div className="mt-12 grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-8">
        <article className="overflow-hidden rounded-[1.75rem] border border-rule bg-mint-soft p-6 shadow-soft sm:p-9">
          <Status>Coming soon</Status>
          <h3 className="display-small mt-4 max-w-[18ch] font-display text-balance">Ask for a price. Get a chart.</h3>
          <p className="mt-3 max-w-[44ch] text-[1rem] leading-relaxed text-ink-700">
            Ask about any stock and get its price, how it moved today and over the month, and a chart, right in the chat. Then buy with one message.
          </p>
          <p className="mt-5 inline-flex max-w-full rounded-full border border-green/25 bg-paper-pure px-4 py-2.5 font-mono text-[0.875rem] text-ink">
            buy 6000 of tesla
          </p>
          <Surface className="mx-auto mt-8 h-[35rem] w-full max-w-[22rem]">
            <Thread script={stocksScript} fadeTop />
          </Surface>
          <p className="mt-4 text-[0.8125rem] leading-relaxed text-ink-700">
            Tokenized stocks: a digital certificate that tracks the share, not the share itself.
          </p>
        </article>

        <article className="rounded-[1.75rem] border border-rule bg-paper-pure p-6 shadow-soft sm:p-9 lg:self-start">
          <Status>AI assistant</Status>
          <h3 className="display-small mt-4 max-w-[18ch] font-display text-balance">Ask why, before you buy.</h3>
          <p className="mt-3 max-w-[44ch] text-[1rem] leading-relaxed text-ink-700">
            Ask things like <em>why is Nvidia up?</em> and get a plain answer built from current prices and news, with the sources named.
          </p>
          <ul className="mt-5 space-y-2.5 text-[0.9375rem] leading-relaxed text-ink-700">
            <li>It explains and suggests. It never trades; you confirm every order yourself.</li>
            <li>It sees the stocks, never your balance or your details.</li>
            <li>General information, not financial advice.</li>
          </ul>
        </article>
      </div>
    </Band>
  );
}
