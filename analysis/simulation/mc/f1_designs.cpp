// F-1 on the launch config: every detector change that was tried, on one table.
// Fast floating-point model of a launch pool (xy=k, 1% fee, PoincareLaunchConfig's detector). It
// reproduces the on-chain replay in test/mc/repro/McReproS4.t.sol (0.477 ETH, spread 10% -> 4.03%).
// From the repo root: g++ -O3 -o /tmp/f1 analysis/simulation/mc/f1_designs.cpp && /tmp/f1
// Columns: what uninformed traders pay on the 60 real launches against the shipped config, and LP
// value against a fixed fee costing them the same (3 flow levels); then the attacker's net saving
// from chopping (S4 inflation draws), bps of TVL: p95, max, mean of the positive part.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <random>
#include <string>
#include <vector>
using namespace std;
struct Cfg {  // shipped launch values
  double k = .5, h = 2, sMax = 8, lam = .9, dFloor = .25, floor_ = .001, clip = 4, kMax = .1, dMax = .1,
         dDown = .01, fee = .01;
  int runGate = 4;
  // candidates
  double slowLam = 0, cap = 2, skip = 0;
  int warm = 0;        // slow sigma cap; warm=1: running mean until the window fills
  double signMin = .0005;
  double rampA = 0, rampB = 1;
  int rampG = 0;  // a run of rampG+ same-way moves is worth rampB*(run-rampA) sigma
  int leak = 0;
  bool oracle = false;  // always standardise by the floor, as a calm pool does
};
struct Pool {
  Cfg c;
  double x = 50, y = 50;
  long blk = 0, last = -1;
  double prev = 0;  // mid = y/x
  double sp = 0, sn = 0, net = 0, tv = 0, ku = 0, kd = 0;
  int ru = 0, rd = 0;
  double slow = 0;
  long n = 0;
  int su = 0, sd = 0;
  bool over = false;
  long samples = 0;
  double mid() const { return y / x; }
  double sigma() const { return tv * (1 - c.lam); }
  void sample() {
    if (blk == last) return;
    last = blk;
    double m = mid();
    if (prev == 0) {
      prev = m;
      return;
    }
    double r = log(m / prev);
    prev = m;
    samples++;
    double se = max(sigma(), c.floor_);
    double rc = c.clip * se;
    r = min(max(r, -rc), rc);
    double sd_ = c.oracle ? c.floor_ : se;
    if (c.slowLam > 0 && n > 0) {
      double cp = c.cap * slow;
      if (cp < sd_ && !(c.warm == 1 && n < 20)) sd_ = max(cp, c.floor_);
    }
    double inc = min(max(r / sd_, -c.clip), c.clip);
    if (c.slowLam > 0 && fabs(r) >= c.skip) {
      n++;
      double l = c.slowLam;
      if (c.warm) l = min(l, 1 - 1.0 / n);
      slow = l * slow + (1 - l) * fabs(r);
    }
    net = c.lam * net + r;
    tv = c.lam * tv + fabs(r);
    double d = tv > 0 ? min(1., fabs(net) / tv) : 0;
    ru = inc > c.k ? ru + 1 : 0;
    rd = -inc > c.k ? rd + 1 : 0;
    sp = min(max(sp + inc - c.k, 0.), c.sMax);
    sn = min(max(sn - inc - c.k, 0.), c.sMax);
    if (c.rampG) {
      if (c.leak) {
        if (r >= c.signMin) {
          su = min(su + 1, c.rampG + 2);
          sd = max(sd - c.leak, 0);
        } else if (-r >= c.signMin) {
          sd = min(sd + 1, c.rampG + 2);
          su = max(su - c.leak, 0);
        }
      } else {
        su = r >= c.signMin ? su + 1 : 0;
        sd = -r >= c.signMin ? sd + 1 : 0;
      }
      if (su >= c.rampG) sp = max(sp, min(c.sMax, c.rampB * (su - c.rampA)));
      if (sd >= c.rampG) sn = max(sn, min(c.sMax, c.rampB * (sd - c.rampA)));
    }
    bool live = d >= c.dFloor;
    auto step = [&](double kp, double S, bool on) {
      if (!on) S = 0;
      double t = S <= c.h ? 0 : (S >= c.sMax ? c.kMax : c.kMax * (S - c.h) / (c.sMax - c.h));
      if (t > kp) return min(kp + c.dMax, t);
      return max(t, kp - c.dDown);
    };
    ku = step(ku, sp, live || ru >= c.runGate || (c.rampG && su >= c.rampG));
    kd = step(kd, sn, live || rd >= c.runGate || (c.rampG && sd >= c.rampG));
  }
  // exact-out: buy0 (price up) or buy1. returns input paid
  double buyOut(bool up, double out) {
    sample();
    double s = up ? ku : kd;
    double& o = up ? x : y;
    double& i = up ? y : x;
    double g = out / (1 - s);
    if (g >= o) return -1;
    double in = i * o / (o - g) - i;
    in /= (1 - c.fee);
    o -= out;
    i += in;
    return in;
  }
  double sellIn(bool up, double in) {
    sample();
    double s = up ? ku : kd;
    double& o = up ? x : y;
    double& i = up ? y : x;  // spend `in`
    double e = in * (1 - c.fee);
    double g = o * e / (i + e);
    double got = g * (1 - s);
    o -= got;
    i += in;
    return got;
  }
  // move mid to tgt; returns (d0,d1) of the trader
  void push(double t, double& d0, double& d1) {
    double m = mid();
    if (fabs(t / m - 1) < 1e-12) return;
    if (t > m) {
      double out = x * (1 - sqrt(m / t));
      double p = buyOut(true, out);
      if (p >= 0) {
        d0 += out;
        d1 -= p;
      }
    } else {
      double out = y * (1 - sqrt(t / m));
      double p = buyOut(false, out);
      if (p >= 0) {
        d1 += out;
        d0 -= p;
      }
    }
  }
  void arb(double p, double& d0, double& d1) {
    sample();
    double m = mid();
    double lo = p * (1 - c.fee) * (1 - ku) * .9999, hi = p * 1.0001 / (1 - c.fee) / (1 - kd);
    if (lo > m)
      push(lo, d0, d1);
    else if (hi < m)
      push(hi, d0, d1);
  }
};
#include <fstream>
#include <map>
#include <sstream>
static string DIR = "analysis/simulation/launch/";
static double med(vector<double> v) {
  sort(v.begin(), v.end());
  size_t n = v.size();
  return n % 2 ? v[n / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}
struct Res {
  double lp, cost, vol, arb;
};
// launch replay: one block per 5-minute bar, arbitrage then one uninformed order
static Res launch(const Cfg& c, const vector<double>& px, double flow) {
  Pool P;
  P.c = c;
  P.x = P.y = 1000;
  P.prev = 0;
  Res R{0, 0, 0, 0};
  for (size_t t = 1; t < px.size(); t++) {
    P.blk = t;
    double a0 = 0, a1 = 0;
    P.arb(px[t], a0, a1);
    R.arb += a0 * px[t] + a1;
    mt19937_64 g(t * 77 + 5);
    double u = (g() % 20000) / 1e4;
    bool z = g() & 1;
    double e = 1000 * sqrt(px[t]) * flow * u;
    bool up = !z;
    double in = up ? e : e / px[t];
    double ox = P.x, oy = P.y;
    double bare = up ? ox * in / (oy + in) : oy * in / (ox + in);
    double got = P.sellIn(up, in);
    R.cost += (bare - got) * (up ? px[t] : 1);
    R.vol += e;
  }
  R.lp = P.x * px.back() + P.y;
  return R;
}
static double interp(const vector<Res>& f, double cost) {
  for (size_t i = 1; i < f.size(); i++)
    if (cost <= f[i].cost) {
      double w = (cost - f[i - 1].cost) / (f[i].cost - f[i - 1].cost);
      return f[i - 1].lp + w * (f[i].lp - f[i - 1].lp);
    }
  return -1;
}
struct E {
  double bt, mu, T, amp;
  int v, t;
  bool up, bg;
  int seed;
  int hist;
};
static double s4(const Cfg& c, const E& e, bool atk) {
  Pool P;
  P.c = c;
  P.prev = P.mid();
  P.last = 0;
  double p = 1, d0 = 0, d1 = 0, u0 = 0, u1 = 0, q;
  if (e.hist) {
    mt19937_64 g(e.seed * 31 + 7);
    normal_distribution<double> n;
    uniform_real_distribution<double> U;
    for (int i = 0; i < e.hist; i++) {
      P.blk++;
      p *= exp(.002 * n(g));
      P.arb(p, u0, u1);
      int k = g() % 4;
      for (int j = 0; j < k; j++) {
        bool z = g() & 1;
        P.sellIn(z, (z ? P.y : P.x) * 5e-5 * pow(100, U(g)));
      }
    }
    p = P.mid();
  }
  q = (e.up ? P.x : P.y) * e.T;
  mt19937_64 g(e.seed);
  auto noise = [&](int i) {
    mt19937_64 h(e.seed * 1000003ull + i);
    uniform_real_distribution<double> U;
    int k = h() % 4;
    for (int j = 0; j < k; j++) {
      bool z = h() & 1;
      P.sellIn(z, (z ? P.y : P.x) * 5e-5 * pow(100, U(h)));
    }
  };
  for (int i = 0; i < e.v; i++) {
    P.blk++;
    if (e.bg) noise(i);
    if (atk) {
      double m = P.mid();
      P.push(m * (i % 2 ? 1 - e.amp : 1 + e.amp), d0, d1);
    }
  }
  P.blk++;
  if (atk) P.push(p, d0, d1);
  for (int i = 1; i <= e.t; i++) {
    P.blk++;
    p *= e.up ? 1 + e.mu * e.bt : 1 - e.mu * e.bt;
    if (i == e.t) {
      double in = P.buyOut(e.up, q);
      if (in < 0) return 1e9;
      if (e.up) {
        d0 += q;
        d1 -= in;
      } else {
        d1 += q;
        d0 -= in;
      }
    }
    if (e.bg) {
      P.arb(p, u0, u1);
      noise(100 + i);
    } else
      P.push(p, u0, u1);
  }
  return -(d0 + d1 / p) * 1.0;
}
int main() {
  vector<vector<double>> px;
  for (int t = 0; t < 60; t++) {
    char f[99];
    snprintf(f, 99, "t%03d.txt", t);
    ifstream i(DIR + f);
    vector<double> v;
    double z;
    while (i >> z) v.push_back(z / 1e18);
    if (v.size() > 2) px.push_back(v);
  }
  vector<pair<string, Cfg>> V;
  Cfg b;
  V.push_back({"shipped", b});

  auto run = [&](int n, double from, int leak) {
    Cfg c;
    c.rampG = n;
    c.rampA = from;
    c.leak = leak;
    return c;
  };  // a run of n is worth (n-from) sigma
  auto slow = [&](double l, double cap, double skip, int gate) {
    Cfg c;
    c.slowLam = l;
    c.cap = cap;
    c.warm = 2;
    c.skip = skip;
    c.runGate = gate;
    return c;
  };
  V.push_back({"slow .99 x2", slow(.99, 2, 0, 4)});
  V.push_back({"slow .9995 x1.5", slow(.9995, 1.5, 0, 2)});
  V.push_back({"same, no dust", slow(.9995, 1.5, .001, 2)});
  V.push_back({"same, gate 1", slow(.9995, 1.5, .001, 1)});
  V.push_back({"run of 8", run(8, 0, 0)});
  V.push_back({"run from 5, n-2", run(5, 2, 0)});
  V.push_back({"run from 4, n", run(4, 0, 0)});
  V.push_back({"leaky run of 8", run(8, 0, 2)});
  {
    Cfg c;
    c.oracle = true;
    c.runGate = 1;
    V.push_back({"always calm scale", c});
  }
  static const double fees[] = {.003, .006, .01, .0125, .015, .02, .025, .03, .04, .05, .07, .1};
  printf(
      "%-18s | launch: trader cost vs shipped, LP at matched cost vs fixed fee (median bps) x3 flows | S4 fresh "
      "pool bt1: p95 max mean+ | bt2 | pool with 1000 blocks of history bt1 | bt2\n",
      "");
  vector<Res> base[3];
  vector<vector<Res>> fx[3];
  double fl[3] = {.0025, .01, .04};
  for (int f = 0; f < 3; f++)
    for (auto& p : px) {
      base[f].push_back(launch(b, p, fl[f]));
      vector<Res> r;
      for (double fee : fees) {
        Cfg c;
        c.fee = fee;
        c.kMax = 0;
        r.push_back(launch(c, p, fl[f]));
      }
      fx[f].push_back(r);
    }
  vector<E> es;
  mt19937_64 g(99);
  uniform_real_distribution<double> U;
  for (int i = 0; i < 6000; i++) {
    E e;
    e.bt = 1;
    e.v = 2 + g() % 29;
    e.amp = (20 + g() % 21) / 1e4;
    e.mu = (20 + g() % 81) / 1e4;
    e.t = 1 + g() % 15;
    e.T = (100 + g() % 2901) / 1e4;
    e.up = g() & 1;
    e.bg = g() & 1;
    e.seed = i + 1;
    es.push_back(e);
  }
  for (auto& [n, c] : V) {
    printf("%-18s |", n.c_str());
    for (int f = 0; f < 3; f++) {
      vector<double> dc, eff;
      for (size_t i = 0; i < px.size(); i++) {
        Res r = launch(c, px[i], fl[f]);
        dc.push_back(r.cost / base[f][i].cost * 100 - 100);
        double z = interp(fx[f][i], r.cost);
        if (z > 0) eff.push_back((r.lp / z - 1) * 1e4);
      }
      printf(" %+5.1f%% %+4.0f", med(dc), med(eff));
    }
    for (int hist : {0, 1000})
      for (double bt : {1., 2.}) {
        vector<double> s;
        double pos = 0;
        int m = hist ? 1200 : 6000;
        for (int i = 0; i < m; i++) {
          E e = es[i];
          e.bt = bt;
          e.hist = hist;
          double H = s4(c, e, false), A = s4(c, e, true);
          if (H > 1e8 || A > 1e8) continue;
          s.push_back((H - A) * 100);
          pos += max(0., s.back());
        }
        sort(s.begin(), s.end());
        printf(" | %4.0f %4.0f %5.1f", s[size_t(.95 * s.size())], s.back(), pos / s.size());
      }
    puts("");
    fflush(stdout);
  }
}
