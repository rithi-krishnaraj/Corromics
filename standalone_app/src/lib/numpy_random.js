// ===========================================================================
// numpy's legacy global random state (np.random.*), bit for bit
//
// Corromics calls np.random.seed(42) before it builds the decoy table
// (np.random.permutation of every column), and SparCC's Dirichlet draws
// continue from that same global state. Reproducing numpy's MT19937 and its
// legacy algorithms gives the same decoy table as the Streamlit app.
// ===========================================================================

class RandomState {
  constructor(seed = 0) {
    this.seed(seed);
  }

  /** np.random.seed(seed) for an integer seed (MT19937 init_genrand). */
  seed(seed) {
    const mt = new Uint32Array(624);
    mt[0] = seed >>> 0;
    for (let i = 1; i < 624; i++) {
      mt[i] = (Math.imul(1812433253, mt[i - 1] ^ (mt[i - 1] >>> 30)) + i) >>> 0;
    }
    this.mt = mt;
    this.pos = 624;
    this.has_gauss = false;
    this.gauss = 0;
  }

  /** The state as a plain object, to hand it to the Web Worker and back. */
  get_state() {
    return { mt: Array.from(this.mt), pos: this.pos, has_gauss: this.has_gauss, gauss: this.gauss };
  }

  set_state(s) {
    this.mt = Uint32Array.from(s.mt);
    this.pos = s.pos;
    this.has_gauss = s.has_gauss;
    this.gauss = s.gauss;
  }

  /** One 32-bit output of the Mersenne Twister. */
  next_uint32() {
    const mt = this.mt;
    if (this.pos >= 624) {
      let i = 0, y;
      for (; i < 624 - 397; i++) {
        y = (mt[i] & 0x80000000) | (mt[i + 1] & 0x7fffffff);
        mt[i] = mt[i + 397] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      for (; i < 623; i++) {
        y = (mt[i] & 0x80000000) | (mt[i + 1] & 0x7fffffff);
        mt[i] = mt[i + 397 - 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      y = (mt[623] & 0x80000000) | (mt[0] & 0x7fffffff);
      mt[623] = mt[396] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      this.pos = 0;
    }
    let y = mt[this.pos++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  /** A double in [0, 1) from 53 random bits (numpy's legacy_double). */
  next_double() {
    const a = this.next_uint32() >>> 5;
    const b = this.next_uint32() >>> 6;
    return (a * 67108864.0 + b) / 9007199254740992.0;
  }

  /** random_interval(max): uniform integer in [0, max] by masked rejection. */
  random_interval(max) {
    if (max === 0) return 0;
    let mask = max;
    mask |= mask >>> 1;
    mask |= mask >>> 2;
    mask |= mask >>> 4;
    mask |= mask >>> 8;
    mask |= mask >>> 16;
    mask >>>= 0;
    let value;
    while ((value = (this.next_uint32() & mask) >>> 0) > max);
    return value;
  }

  /** np.random.shuffle(arr) for a 1-d array (in place). */
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.random_interval(i);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  /** np.random.permutation(values): a shuffled copy. */
  permutation(values) {
    return this.shuffle(Array.from(values));
  }

  /** legacy_gauss: polar Box-Muller that keeps the second value for the next call. */
  legacy_gauss() {
    if (this.has_gauss) {
      const tmp = this.gauss;
      this.has_gauss = false;
      this.gauss = 0;
      return tmp;
    }
    let x1, x2, r2;
    do {
      x1 = 2.0 * this.next_double() - 1.0;
      x2 = 2.0 * this.next_double() - 1.0;
      r2 = x1 * x1 + x2 * x2;
    } while (r2 >= 1.0 || r2 === 0.0);
    const f = Math.sqrt(-2.0 * Math.log(r2) / r2);
    this.gauss = f * x1;
    this.has_gauss = true;
    return f * x2;
  }

  legacy_standard_exponential() {
    return -Math.log(1.0 - this.next_double());
  }

  /** legacy_standard_gamma(shape): Marsaglia & Tsang, as in numpy's legacy-distributions.c. */
  legacy_standard_gamma(shape) {
    if (shape === 1.0) return this.legacy_standard_exponential();
    if (shape === 0.0) return 0.0;
    if (shape < 1.0) {
      for (;;) {
        const U = this.next_double();
        const V = this.legacy_standard_exponential();
        if (U <= 1.0 - shape) {
          const X = Math.pow(U, 1.0 / shape);
          if (X <= V) return X;
        } else {
          const Y = -Math.log((1 - U) / shape);
          const X = Math.pow(1.0 - shape + shape * Y, 1.0 / shape);
          if (X <= V + Y) return X;
        }
      }
    }
    const b = shape - 1.0 / 3.0;
    const c = 1.0 / Math.sqrt(9 * b);
    for (;;) {
      let X, V;
      do {
        X = this.legacy_gauss();
        V = 1.0 + c * X;
      } while (V <= 0.0);
      V = V * V * V;
      const U = this.next_double();
      if (U < 1.0 - 0.0331 * (X * X) * (X * X)) return b * V;
      if (Math.log(U) < 0.5 * X * X + b * (1.0 - V + Math.log(V))) return b * V;
    }
  }

  /** np.random.dirichlet(alpha) for one vector of concentrations. */
  dirichlet(alpha) {
    if (alpha.some((a) => !(a > 0))) throw new Error("alpha <= 0");
    const out = new Float64Array(alpha.length);
    let acc = 0.0;
    for (let j = 0; j < alpha.length; j++) {
      out[j] = this.legacy_standard_gamma(alpha[j]);
      acc += out[j];
    }
    const invacc = 1 / acc;
    for (let j = 0; j < alpha.length; j++) out[j] = out[j] * invacc;
    return out;
  }
}

/** The global numpy random state that np.random.seed() / np.random.permutation() use. */
const np_random = new RandomState(0);
