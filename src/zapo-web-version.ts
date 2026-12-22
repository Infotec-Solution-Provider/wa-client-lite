import { fetchLatestWaWebVersion, WA_VERSION, type Logger } from "zapo-js";

const CACHE_MS = 6 * 60 * 60_000;
const RETRY_MS = 60_000;

// All instances share the public Web revision, never a WhatsApp session.
export class ZapoWebVersions {
  private current = WA_VERSION;
  private refreshAt = 0;
  private retryAt = 0;
  private pending: Promise<void> | undefined;

  constructor(
    private readonly logger: Pick<Logger, "warn" | "info">,
    private readonly lookup = fetchLatestWaWebVersion,
    private readonly now = Date.now,
  ) {}

  async resolve(): Promise<string> {
    if (!this.pending && this.now() >= this.refreshAt) {
      this.pending = this.refresh().finally(() => {
        this.pending = undefined;
      });
    }
    await this.pending;
    return this.current;
  }

  reject(version: string): void {
    // A late 405 from another socket must not evict a newer revision.
    if (version !== this.current) return;
    const now = this.now();
    if (now >= this.retryAt) {
      this.refreshAt = now;
      this.retryAt = now + RETRY_MS;
    } else {
      this.refreshAt = Math.min(this.refreshAt, this.retryAt);
    }
  }

  private async refresh(): Promise<void> {
    try {
      const { version } = await this.lookup({ timeoutMs: 5_000 });
      if (!/^2\.3000\.[1-9]\d*$/.test(version) || Number(version.split(".")[2]) > 0xffffffff) {
        throw new Error("Invalid WhatsApp Web revision");
      }
      this.current = version;
      this.refreshAt = this.now() + CACHE_MS;
      this.logger.info("Selected WhatsApp Web revision", { version });
    } catch {
      this.retryAt = this.refreshAt = this.now() + RETRY_MS;
      this.logger.warn("WhatsApp Web revision unavailable, keeping previous version", {
        version: this.current,
      });
    }
  }
}
