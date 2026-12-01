import type { ZodTypeAny, z } from 'zod';
import type { InvokeChannel } from '../../shared/ipc';
import type { Logger } from './logger';

export interface Services {
  logger: Logger;
  
  confirm: (opts: { title: string; message: string; detail?: string; danger?: boolean }) => Promise<boolean>;
  emit: (channel: string, payload: unknown) => void;
  paths: { data: string };
}

type Handler = (payload: unknown) => Promise<unknown> | unknown;





export class Registry {
  private handlers = new Map<InvokeChannel, { schema: ZodTypeAny | null; run: Handler }>();
  private disposers: (() => void)[] = [];

  constructor(public services: Services) {}

  handle<S extends ZodTypeAny>(channel: InvokeChannel, schema: S, run: (payload: z.infer<S>) => Promise<unknown> | unknown): void;
  handle(channel: InvokeChannel, schema: null, run: () => Promise<unknown> | unknown): void;
  handle(channel: InvokeChannel, schema: ZodTypeAny | null, run: Handler): void {
    if (this.handlers.has(channel)) throw new Error(`Canal déjà enregistré : ${channel}`);
    this.handlers.set(channel, { schema, run });
  }

  onDispose(fn: () => void): void {
    this.disposers.push(fn);
  }

  async invoke(channel: string, payload: unknown): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    const h = this.handlers.get(channel as InvokeChannel);
    if (!h) return { ok: false, error: `Canal inconnu : ${channel}` };
    try {
      let input: unknown = undefined;
      if (h.schema) {
        const parsed = h.schema.safeParse(payload);
        if (!parsed.success) {
          return { ok: false, error: 'Paramètres invalides : ' + parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(' ; ') };
        }
        input = parsed.data;
      }
      return { ok: true, data: await h.run(input) };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.services.logger.error('ipc', `${channel} : ${msg}`);
      return { ok: false, error: msg };
    }
  }

  channels(): string[] {
    return [...this.handlers.keys()];
  }

  dispose(): void {
    for (const d of this.disposers) d();
  }
}
