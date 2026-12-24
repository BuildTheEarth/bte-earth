import type {Job, Reply, Results, Setup} from './ground.worker';

interface Waiting {
  job: Job;
  /** Lower comes first. */
  priority: number;
  resolve: (value: any) => void;
  reject: (error: Error) => void;
}

/** Work that one thread has at a time: enough to load files while it computes, few enough that something more urgent soon gets its turn. */
const AT_ONCE = 4;

/** Spreads work over background threads, the most urgent first. A place goes to the thread that has its data at hand, unless that is busy. */
export class Pool {
  private readonly threads: {worker: Worker; busy: number}[];
  private readonly queue: (Waiting & {home?: Pool['threads'][number]})[] = [];
  private readonly running = new Map<number, Waiting & {thread: Pool['threads'][number]}>();
  private next = 0;

  constructor(count: number) {
    this.threads = Array.from({length: count}, () => {
      const thread = {worker: new Worker(new URL('./ground.worker.ts', import.meta.url), {type: 'module'}), busy: 0};
      thread.worker.onmessage = ({data}: MessageEvent<Reply>) => {
        const work = this.running.get(data.id);
        if (!work) return;
        this.running.delete(data.id);
        thread.busy--;
        this.start();
        if (data.error === undefined) work.resolve(data.result);
        else work.reject(new Error(data.error));
      };
      thread.worker.onerror = event => {
        for (const [id, work] of this.running) if (work.thread === thread) {
          this.running.delete(id);
          work.reject(new Error(`Background thread: ${event.message}`));
        }
        thread.busy = 0;
        this.start();
      };
      return thread;
    });
  }

  private start() {
    while (this.queue.length) {
      let best = 0;
      for (let i = 1; i < this.queue.length; i++) if (this.queue[i].priority < this.queue[best].priority) best = i;
      const idle = this.threads.reduce((a, b) => b.busy < a.busy ? b : a), {home} = this.queue[best];
      const thread = home && home.busy < Math.min(AT_ONCE, idle.busy + 2) ? home : idle;
      if (thread.busy >= AT_ONCE) return;
      this.send(this.queue.splice(best, 1)[0], thread);
    }
  }

  private send(work: Waiting, thread: Pool['threads'][number]) {
    const id = this.next++;
    this.running.set(id, {...work, thread});
    thread.busy++;
    thread.worker.postMessage({id, job: work.job});
  }

  /** Whether more work would start right away. */
  get room() {
    return !this.queue.length && this.threads.some(t => t.busy < AT_ONCE);
  }

  /** @param x, y the place this is about, in any unit */
  run<K extends Job['kind']>(job: Job & {kind: K}, x: number, y: number, priority: number): Promise<Results[K]> {
    return new Promise((resolve, reject) => {
      this.queue.push({job, priority, resolve, reject, home: this.threads[Math.abs(Math.imul(x, 7) + Math.imul(y, 13)) % this.threads.length]});
      this.start();
    });
  }

  /** Work that needs this waits for it by itself. */
  async setup(setup: Setup) {
    await Promise.all(this.threads.map(thread => new Promise((resolve, reject) => this.send({job: {kind: 'setup', setup}, priority: 0, resolve, reject}, thread))));
  }
}

export const pool = new Pool(Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1)));
