/**
 * Runs a few jobs at a time. One that takes longer than `patience` gives its place to the next, so it cannot hold up the others
 * however long it takes.
 */
export class Slots {
  readonly #waiting: (() => void)[] = [];
  readonly #patience: number;
  #free: number;

  constructor(count: number, patience: number) {
    this.#free = count;
    this.#patience = patience;
  }

  async run<Result>(work: () => Promise<Result>): Promise<Result> {
    if (this.#free > 0) this.#free -= 1;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    let isHeld = true;
    const release = () => {
      if (!isHeld) return;
      isHeld = false;
      clearTimeout(timer);
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free += 1;
    };
    const timer = setTimeout(release, this.#patience).unref();
    try {
      return await work();
    } finally {
      release();
    }
  }
}
