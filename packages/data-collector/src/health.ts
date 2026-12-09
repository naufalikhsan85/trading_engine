import http from 'node:http';

interface SourceState {
  lastMessageAt: number | null;
  reconnects: number;
  errors: number;
}

/** Collector liveness. Staleness is reported only; acting on it (kill switch) belongs to the executor. */
export class Health {
  private readonly sources = new Map<string, SourceState>();
  private dropped = 0;
  private written = 0;
  private lastFlushAt: number | null = null;

  private state(key: string): SourceState {
    let s = this.sources.get(key);
    if (!s) {
      s = { lastMessageAt: null, reconnects: 0, errors: 0 };
      this.sources.set(key, s);
    }
    return s;
  }

  touch(key: string, now = Date.now()): void {
    this.state(key).lastMessageAt = now;
  }
  reconnect(key: string): void {
    this.state(key).reconnects++;
  }
  error(key: string): void {
    this.state(key).errors++;
  }
  dropRows(n: number): void {
    this.dropped += n;
  }
  flushed(rows: number, now = Date.now()): void {
    this.written += rows;
    this.lastFlushAt = now;
  }

  snapshot(now = Date.now()) {
    const sources: Record<string, { ageMs: number | null; reconnects: number; errors: number }> = {};
    for (const [k, s] of this.sources) {
      sources[k] = {
        ageMs: s.lastMessageAt === null ? null : now - s.lastMessageAt,
        reconnects: s.reconnects,
        errors: s.errors,
      };
    }
    return {
      sources,
      rowsWritten: this.written,
      rowsDropped: this.dropped,
      lastFlushAgeMs: this.lastFlushAt === null ? null : now - this.lastFlushAt,
    };
  }

  serve(port: number): http.Server | null {
    if (port === 0) return null;
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(this.snapshot()));
    });
    server.listen(port, '127.0.0.1');
    return server;
  }
}
