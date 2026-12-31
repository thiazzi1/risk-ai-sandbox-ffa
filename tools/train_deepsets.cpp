// Fast C++ (-O3) Trainer for Seer 3's 5,505-param DeepSets (InteractionMLP)
// Loss: Exact Top-Bucket Marginalized Plackett-Luce + 0.25 * Differentiable 384-op PL-to-FoR MSE
//       with Turn-Progress Weighting, AdamW, Cosine LR, and Game-Level Holdout Early Stopping!
//
// Compile: g++ -O3 -march=native -std=c++17 tools/train_deepsets.cpp -o /tmp/train_deepsets -lm
// Run:     /tmp/train_deepsets /tmp/seer3_data_g1.bin /tmp/seer3_weights.b64 35

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <numeric>
#include <random>
#include <string>
#include <vector>

static constexpr int D_SEAT = 28;
static constexpr int D_GLOB = 12;
static constexpr int H = 32;
static constexpr int D_DEC = H * 3 + D_GLOB; // 108

static constexpr int W1_OFF = 0;
static constexpr int B1_OFF = H * D_SEAT;           // 896
static constexpr int W2_OFF = B1_OFF + H;           // 928
static constexpr int B2_OFF = W2_OFF + H * H;       // 1952
static constexpr int W3_OFF = B2_OFF + H;           // 1984
static constexpr int B3_OFF = W3_OFF + H * D_DEC;   // 5440
static constexpr int W4_OFF = B3_OFF + H;           // 5472
static constexpr int B4_OFF = W4_OFF + H;           // 5504
static constexpr int N_PARAMS = B4_OFF + 1;         // 5505

static constexpr double FOR_W[6] = {12.0, 10.0, 8.0, 6.0, 4.0, 2.0};

#pragma pack(push, 1)
struct Frame {
  int32_t gameId;
  int32_t aliveMask;
  int32_t tiedTopAlive;
  int32_t nAliveOrder;
  int32_t aliveOrder[6];
  float turnWeight;
  float realizedFoR[6];
  float featSeat[6 * D_SEAT];
  float featGlob[D_GLOB];
};
#pragma pack(pop)

static_assert(sizeof(Frame) == 788, "Frame size must match JS generator (788 bytes)");

static const char B64_TBL[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
std::string to_base64(const uint8_t* data, size_t len) {
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = (uint32_t(data[i]) << 16);
    if (i + 1 < len) v |= (uint32_t(data[i + 1]) << 8);
    if (i + 2 < len) v |= uint32_t(data[i + 2]);
    out.push_back(B64_TBL[(v >> 18) & 63]);
    out.push_back(B64_TBL[(v >> 12) & 63]);
    out.push_back(i + 1 < len ? B64_TBL[(v >> 6) & 63] : '=');
    out.push_back(i + 2 < len ? B64_TBL[v & 63] : '=');
  }
  return out;
}

struct Activations {
  double h1[6][H];
  double emb[6][H];
  double meanP[H];
  double maxP[H];
  int maxArg[H];
  double decIn[6][D_DEC];
  double decH[6][H];
  double logits[6];
  int aliveCnt;
};

void forward_one(const std::vector<double>& W, const Frame& fr, Activations& act) {
  act.aliveCnt = 0;
  for (int j = 0; j < H; j++) { act.meanP[j] = 0.0; act.maxP[j] = -1e18; act.maxArg[j] = -1; }

  for (int q = 0; q < 6; q++) {
    if (!(fr.aliveMask & (1 << q))) { act.logits[q] = -1e9; continue; }
    act.aliveCnt++;
    const float* x = fr.featSeat + q * D_SEAT;
    for (int j = 0; j < H; j++) {
      double s = W[B1_OFF + j];
      const double* wrow = &W[W1_OFF + j * D_SEAT];
      for (int k = 0; k < D_SEAT; k++) s += wrow[k] * double(x[k]);
      act.h1[q][j] = s > 0.0 ? s : 0.0;
    }
    for (int j = 0; j < H; j++) {
      double s = W[B2_OFF + j];
      const double* wrow = &W[W2_OFF + j * H];
      for (int k = 0; k < H; k++) s += wrow[k] * act.h1[q][k];
      double v = s > 0.0 ? s : 0.0;
      act.emb[q][j] = v;
      act.meanP[j] += v;
      if (v > act.maxP[j]) { act.maxP[j] = v; act.maxArg[j] = q; }
    }
  }
  double invA = 1.0 / std::max(1, act.aliveCnt);
  for (int j = 0; j < H; j++) act.meanP[j] *= invA;

  double lSum = 0.0;
  for (int q = 0; q < 6; q++) {
    if (!(fr.aliveMask & (1 << q))) continue;
    double* din = act.decIn[q];
    for (int j = 0; j < H; j++) {
      din[j] = act.emb[q][j];
      din[H + j] = act.meanP[j];
      din[2 * H + j] = act.maxP[j];
    }
    for (int k = 0; k < D_GLOB; k++) din[3 * H + k] = double(fr.featGlob[k]);
    for (int j = 0; j < H; j++) {
      double s = W[B3_OFF + j];
      const double* wrow = &W[W3_OFF + j * D_DEC];
      for (int k = 0; k < D_DEC; k++) s += wrow[k] * din[k];
      act.decH[q][j] = s > 0.0 ? s : 0.0;
    }
    double out = W[B4_OFF];
    for (int j = 0; j < H; j++) out += W[W4_OFF + j] * act.decH[q][j];
    act.logits[q] = out;
    lSum += out;
  }
  double meanL = lSum * invA;
  for (int q = 0; q < 6; q++) if (fr.aliveMask & (1 << q)) act.logits[q] -= meanL;
}

// Compute exact 384-op PL expected FoR points E[FoR] and exact analytic gradient d(MSE)/d(logits)
// via reverse-mode differentiation through the 64-state bitmask DP!
double pl_for_loss_and_grad(const double logits[6], int aliveMask, const float realizedFoR[6],
                            double outExpFoR[6], double dLogitsOut[6]) {
  int k = 0, seatOf[6];
  double maxL = -1e18;
  for (int q = 0; q < 6; q++) {
    outExpFoR[q] = 0.0; dLogitsOut[q] = 0.0;
    if (aliveMask & (1 << q)) { seatOf[k++] = q; if (logits[q] > maxL) maxL = logits[q]; }
  }
  if (k <= 1) return 0.0;

  double exps[6];
  for (int i = 0; i < k; i++) exps[i] = std::exp(logits[seatOf[i]] - maxL);
  int M = 1 << k;
  double remSum[64], dp[64];
  int pop[64];
  for (int m = 0; m < M; m++) {
    dp[m] = 0.0;
    pop[m] = __builtin_popcount(m);
    double rs = 0.0;
    for (int i = 0; i < k; i++) if (!(m & (1 << i))) rs += exps[i];
    remSum[m] = rs;
  }
  dp[0] = 1.0;
  for (int m = 0; m < M - 1; m++) {
    double pm = dp[m];
    if (pm < 1e-15) continue;
    double wRank = FOR_W[pop[m]];
    double invD = 1.0 / std::max(1e-15, remSum[m]);
    for (int i = 0; i < k; i++) {
      if (m & (1 << i)) continue;
      double pNext = pm * exps[i] * invD;
      dp[m | (1 << i)] += pNext;
      outExpFoR[seatOf[i]] += pNext * wRank;
    }
  }

  // Normalized MSE on FoR points (divided by 144 so scale matches PL NLL!)
  double mse = 0.0;
  double dExpF[6] = {0};
  for (int i = 0; i < k; i++) {
    int s = seatOf[i];
    double diff = outExpFoR[s] - double(realizedFoR[s]);
    mse += (diff * diff) / (144.0 * k);
    dExpF[i] = (2.0 * diff) / (144.0 * k);
  }

  // Reverse-mode backprop through the 64-state bitmask DP!
  double dDp[64] = {0};
  double dLogL[6] = {0};
  for (int m = M - 2; m >= 0; m--) {
    double pm = dp[m];
    if (pm < 1e-15) continue;
    double wRank = FOR_W[pop[m]];
    double invD = 1.0 / std::max(1e-15, remSum[m]);
    double sumG = 0.0;
    double gEdge[6] = {0};
    for (int i = 0; i < k; i++) {
      if (m & (1 << i)) continue;
      double qProb = exps[i] * invD;
      double pNext = pm * qProb;
      double gNext = dDp[m | (1 << i)] + dExpF[i] * wRank;
      dDp[m] += gNext * qProb;
      gEdge[i] = gNext * pNext;
      sumG += gEdge[i];
    }
    for (int i = 0; i < k; i++) {
      if (m & (1 << i)) continue;
      double qProb = exps[i] * invD;
      dLogL[i] += gEdge[i] - qProb * sumG;
    }
  }
  for (int i = 0; i < k; i++) dLogitsOut[seatOf[i]] = dLogL[i];
  return mse;
}

// Exact Top-Bucket Marginalized Plackett-Luce Loss + Gradient (exact permutation sum for m<=4, Weng-Lin for m>=5)
double pl_rank_loss_and_grad(const double logits[6], const Frame& fr, double dLogitsOut[6]) {
  for (int q = 0; q < 6; q++) dLogitsOut[q] = 0.0;
  int n = fr.nAliveOrder;
  if (n <= 1) return 0.0;
  int m = std::max(1, std::min(n, fr.tiedTopAlive));

  double maxL = -1e18;
  for (int i = 0; i < n; i++) maxL = std::max(maxL, logits[fr.aliveOrder[i]]);
  double exps[6];
  for (int i = 0; i < n; i++) exps[i] = std::exp(logits[fr.aliveOrder[i]] - maxL);

  double loss = 0.0;

  // 1. Strict eliminated tail (positions m .. n-2)
  for (int pos = m; pos < n - 1; pos++) {
    double denom = 0.0;
    for (int j = pos; j < n; j++) denom += exps[j];
    loss -= (logits[fr.aliveOrder[pos]] - maxL) - std::log(std::max(1e-15, denom));
    dLogitsOut[fr.aliveOrder[pos]] -= 1.0;
    for (int j = pos; j < n; j++) dLogitsOut[fr.aliveOrder[j]] += exps[j] / std::max(1e-15, denom);
  }

  // 2. Top bucket (positions 0 .. m-1)
  if (m == 1) {
    double denom = 0.0;
    for (int j = 0; j < n; j++) denom += exps[j];
    loss -= (logits[fr.aliveOrder[0]] - maxL) - std::log(std::max(1e-15, denom));
    dLogitsOut[fr.aliveOrder[0]] -= 1.0;
    for (int j = 0; j < n; j++) dLogitsOut[fr.aliveOrder[j]] += exps[j] / std::max(1e-15, denom);
  } else if (m <= 4) {
    // Exact marginalization over all m! internal permutations (m=2:2, m=3:6, m=4:24)
    double tailSum = 0.0;
    for (int j = m; j < n; j++) tailSum += exps[j];

    int perm[4];
    for (int i = 0; i < m; i++) perm[i] = i;
    double logP[24], dPerm[24][6];
    int nP = 0;
    double maxLP = -1e18;
    do {
      double lp = 0.0;
      for (int q = 0; q < 6; q++) dPerm[nP][q] = 0.0;
      for (int step = 0; step < m; step++) {
        // If step == n - 1, only 1 player left -> prob 1
        if (step == n - 1) break;
        double denom = tailSum;
        for (int j = step; j < m; j++) denom += exps[perm[j]];
        int winner = fr.aliveOrder[perm[step]];
        lp += (logits[winner] - maxL) - std::log(std::max(1e-15, denom));
        dPerm[nP][winner] += 1.0;
        for (int j = step; j < m; j++) {
          int s = fr.aliveOrder[perm[j]];
          dPerm[nP][s] -= exps[perm[j]] / std::max(1e-15, denom);
        }
        for (int j = m; j < n; j++) {
          int s = fr.aliveOrder[j];
          dPerm[nP][s] -= exps[j] / std::max(1e-15, denom);
        }
      }
      logP[nP] = lp;
      if (lp > maxLP) maxLP = lp;
      nP++;
    } while (std::next_permutation(perm, perm + m));

    double sumW = 0.0;
    for (int p = 0; p < nP; p++) sumW += std::exp(logP[p] - maxLP);
    double logMarg = maxLP + std::log(std::max(1e-15, sumW));
    loss -= logMarg;
    for (int p = 0; p < nP; p++) {
      double w = std::exp(logP[p] - maxLP) / std::max(1e-15, sumW);
      for (int q = 0; q < 6; q++) dLogitsOut[q] -= w * dPerm[p][q];
    }
  } else {
    // Weng-Lin Tie-Root PL fallback for 5-6 way stalemate splits
    double denom = 0.0;
    for (int j = 0; j < n; j++) denom += exps[j];
    double meanTop = 0.0;
    for (int j = 0; j < m; j++) meanTop += (logits[fr.aliveOrder[j]] - maxL);
    meanTop /= double(m);
    loss -= meanTop - std::log(std::max(1e-15, denom));
    for (int j = 0; j < m; j++) dLogitsOut[fr.aliveOrder[j]] -= 1.0 / double(m);
    for (int j = 0; j < n; j++) dLogitsOut[fr.aliveOrder[j]] += exps[j] / std::max(1e-15, denom);
  }
  return loss;
}

void backward_one(const std::vector<double>& W, const Frame& fr, const Activations& act,
                  const double dLogitsRaw[6], double sampleW, std::vector<double>& G) {
  // Account for zero-centering of active logits
  double sumDL = 0.0;
  for (int q = 0; q < 6; q++) if (fr.aliveMask & (1 << q)) sumDL += dLogitsRaw[q];
  double meanDL = sumDL / std::max(1, act.aliveCnt);

  double dEmb[6][H] = {{0}};
  double dMeanP[H] = {0};
  double dMaxP[H] = {0};

  // Decoder backward
  for (int q = 0; q < 6; q++) {
    if (!(fr.aliveMask & (1 << q))) continue;
    double dl = (dLogitsRaw[q] - meanDL) * sampleW;
    G[B4_OFF] += dl;
    double dDecH[H];
    for (int j = 0; j < H; j++) {
      G[W4_OFF + j] += dl * act.decH[q][j];
      dDecH[j] = act.decH[q][j] > 0.0 ? dl * W[W4_OFF + j] : 0.0;
    }
    const double* din = act.decIn[q];
    for (int j = 0; j < H; j++) {
      double g = dDecH[j];
      if (g == 0.0) continue;
      G[B3_OFF + j] += g;
      double* gw = &G[W3_OFF + j * D_DEC];
      const double* wrow = &W[W3_OFF + j * D_DEC];
      for (int k = 0; k < D_DEC; k++) gw[k] += g * din[k];
      for (int k = 0; k < H; k++) {
        dEmb[q][k] += g * wrow[k];
        dMeanP[k] += g * wrow[H + k];
        dMaxP[k] += g * wrow[2 * H + k];
      }
    }
  }

  // Pool backward
  double invA = 1.0 / std::max(1, act.aliveCnt);
  for (int j = 0; j < H; j++) {
    for (int q = 0; q < 6; q++) if (fr.aliveMask & (1 << q)) dEmb[q][j] += dMeanP[j] * invA;
    if (act.maxArg[j] >= 0) dEmb[act.maxArg[j]][j] += dMaxP[j];
  }

  // Encoder backward
  for (int q = 0; q < 6; q++) {
    if (!(fr.aliveMask & (1 << q))) continue;
    double dH1[H] = {0};
    for (int j = 0; j < H; j++) {
      double g = act.emb[q][j] > 0.0 ? dEmb[q][j] : 0.0;
      if (g == 0.0) continue;
      G[B2_OFF + j] += g;
      double* gw = &G[W2_OFF + j * H];
      const double* wrow = &W[W2_OFF + j * H];
      for (int k = 0; k < H; k++) {
        gw[k] += g * act.h1[q][k];
        dH1[k] += g * wrow[k];
      }
    }
    const float* x = fr.featSeat + q * D_SEAT;
    for (int j = 0; j < H; j++) {
      double g = act.h1[q][j] > 0.0 ? dH1[j] : 0.0;
      if (g == 0.0) continue;
      G[B1_OFF + j] += g;
      double* gw = &G[W1_OFF + j * D_SEAT];
      for (int k = 0; k < D_SEAT; k++) gw[k] += g * double(x[k]);
    }
  }
}

int main(int argc, char** argv) {
  if (argc < 3) {
    std::cerr << "Usage: train_deepsets <data.bin> <out_weights.b64> [epochs=30] [batch=64] [lr=0.0025]\n";
    return 1;
  }
  std::string inPath = argv[1];
  std::string outPath = argv[2];
  int epochs = argc > 3 ? std::atoi(argv[3]) : 30;
  int batchSize = argc > 4 ? std::atoi(argv[4]) : 64;
  double baseLR = argc > 5 ? std::atof(argv[5]) : 0.0025;

  std::ifstream fin(inPath, std::ios::binary | std::ios::ate);
  if (!fin) { std::cerr << "Cannot open " << inPath << "\n"; return 1; }
  size_t fsize = fin.tellg();
  fin.seekg(0);
  size_t nFrames = fsize / sizeof(Frame);
  std::vector<Frame> frames(nFrames);
  fin.read(reinterpret_cast<char*>(frames.data()), nFrames * sizeof(Frame));

  // Strict game-level 85/15 train/val split (zero leakage!)
  std::vector<size_t> trainIdx, valIdx;
  for (size_t i = 0; i < nFrames; i++) {
    if (frames[i].nAliveOrder < 2) continue;
    if ((frames[i].gameId % 20) < 3) valIdx.push_back(i);
    else trainIdx.push_back(i);
  }
  std::cout << "Loaded " << nFrames << " frames -> train=" << trainIdx.size() << ", val=" << valIdx.size() << " (N_PARAMS=" << N_PARAMS << ")\n";

  // He initialization
  std::mt19937 rng(20261231);
  std::vector<double> W(N_PARAMS, 0.0), bestW(N_PARAMS, 0.0);
  auto initLayer = [&](int off, int rows, int cols) {
    double sd = std::sqrt(2.0 / double(cols));
    std::normal_distribution<double> nd(0.0, sd);
    for (int i = 0; i < rows * cols; i++) W[off + i] = nd(rng);
  };
  initLayer(W1_OFF, H, D_SEAT);
  initLayer(W2_OFF, H, H);
  initLayer(W3_OFF, H, D_DEC);
  initLayer(W4_OFF, 1, H);

  // AdamW state
  std::vector<double> m1(N_PARAMS, 0.0), m2(N_PARAMS, 0.0), G(N_PARAMS, 0.0);
  const double beta1 = 0.9, beta2 = 0.999, eps = 1e-8, wd = 1e-3, forAuxW = 0.25;
  int step = 0;
  double bestValLoss = 1e18;

  Activations act;
  for (int ep = 1; ep <= epochs; ep++) {
    std::shuffle(trainIdx.begin(), trainIdx.end(), rng);
    double lr = baseLR * 0.5 * (1.0 + std::cos(M_PI * double(ep - 1) / double(epochs)));
    double trLossSum = 0.0, trW = 0.0;

    for (size_t b = 0; b < trainIdx.size(); b += batchSize) {
      size_t end = std::min(trainIdx.size(), b + size_t(batchSize));
      std::fill(G.begin(), G.end(), 0.0);
      double bWeight = 0.0;
      for (size_t idx = b; idx < end; idx++) {
        const Frame& fr = frames[trainIdx[idx]];
        forward_one(W, fr, act);
        double dPL[6], dFoR[6], expFoR[6];
        double lPL = pl_rank_loss_and_grad(act.logits, fr, dPL);
        double lFoR = pl_for_loss_and_grad(act.logits, fr.aliveMask, fr.realizedFoR, expFoR, dFoR);
        double dTot[6];
        for (int q = 0; q < 6; q++) dTot[q] = dPL[q] + forAuxW * dFoR[q];
        double sw = double(fr.turnWeight);
        backward_one(W, fr, act, dTot, sw, G);
        trLossSum += sw * (lPL + forAuxW * lFoR);
        trW += sw;
        bWeight += sw;
      }
      step++;
      double invB = 1.0 / std::max(1e-6, bWeight);
      double bc1 = 1.0 - std::pow(beta1, step);
      double bc2 = 1.0 - std::pow(beta2, step);
      for (int i = 0; i < N_PARAMS; i++) {
        double gi = G[i] * invB;
        // Clip gradient mildly for stability
        if (gi > 5.0) gi = 5.0; else if (gi < -5.0) gi = -5.0;
        m1[i] = beta1 * m1[i] + (1.0 - beta1) * gi;
        m2[i] = beta2 * m2[i] + (1.0 - beta2) * gi * gi;
        double mh = m1[i] / bc1;
        double vh = m2[i] / bc2;
        W[i] -= lr * (mh / (std::sqrt(vh) + eps) + wd * W[i]);
      }
    }

    // Validation evaluation: composite loss, pairwise concordance, top-1 accuracy, FoR RMSE
    double valLoss = 0.0, valW = 0.0, sqErr = 0.0;
    long long pairTot = 0, pairOk = 0, top1Tot = 0, top1Ok = 0, nForPts = 0;
    for (size_t idx : valIdx) {
      const Frame& fr = frames[idx];
      forward_one(W, fr, act);
      double dPL[6], dFoR[6], expFoR[6];
      double lPL = pl_rank_loss_and_grad(act.logits, fr, dPL);
      double lFoR = pl_for_loss_and_grad(act.logits, fr.aliveMask, fr.realizedFoR, expFoR, dFoR);
      double sw = double(fr.turnWeight);
      valLoss += sw * (lPL + forAuxW * lFoR);
      valW += sw;

      int n = fr.nAliveOrder, m = std::max(1, std::min(n, fr.tiedTopAlive));
      for (int i = 0; i < n; i++) {
        int s = fr.aliveOrder[i];
        double diff = expFoR[s] - double(fr.realizedFoR[s]);
        sqErr += diff * diff;
        nForPts++;
      }
      if (m == 1) {
        top1Tot++;
        int bestS = fr.aliveOrder[0];
        for (int i = 1; i < n; i++) if (act.logits[fr.aliveOrder[i]] > act.logits[bestS]) bestS = fr.aliveOrder[i];
        if (bestS == fr.aliveOrder[0]) top1Ok++;
      }
      for (int i = 0; i < n; i++) {
        for (int j = i + 1; j < n; j++) {
          if (i < m && j < m) continue; // skip tied top-m pairs
          pairTot++;
          if (act.logits[fr.aliveOrder[i]] > act.logits[fr.aliveOrder[j]]) pairOk++;
        }
      }
    }
    double avgVal = valLoss / std::max(1e-6, valW);
    double rmse = std::sqrt(sqErr / std::max(1LL, nForPts));
    double conc = 100.0 * double(pairOk) / std::max(1LL, pairTot);
    double top1 = 100.0 * double(top1Ok) / std::max(1LL, top1Tot);
    bool improved = avgVal < bestValLoss;
    if (improved) { bestValLoss = avgVal; bestW = W; }
    if (ep == 1 || ep % 5 == 0 || ep == epochs || improved) {
      std::printf("Ep %2d/%d | lr=%.4f | tr=%.4f | val=%.4f%s | pair=%.2f%% | top1=%.2f%% | FoR_RMSE=%.3f\n",
                  ep, epochs, lr, trLossSum / std::max(1e-6, trW), avgVal, improved ? "*" : " ", conc, top1, rmse);
    }
  }

  // Export best float32 weights as Base64
  std::vector<float> f32(N_PARAMS);
  for (int i = 0; i < N_PARAMS; i++) f32[i] = float(bestW[i]);
  std::string b64 = to_base64(reinterpret_cast<const uint8_t*>(f32.data()), f32.size() * sizeof(float));
  std::ofstream fout(outPath);
  fout << b64;
  fout.close();
  std::cout << "Saved best " << N_PARAMS << " float32 weights (" << b64.size() << " b64 chars) to " << outPath << "\n";
  return 0;
}
