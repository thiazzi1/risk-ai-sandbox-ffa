"""Run after changing env.js or net.py:  python check.py data/d1.bin
Confirms that every recorded move is legal, that playing and training agree, and that rotating the seats changes nothing."""
import sys, numpy as np, torch
from net import *
torch.set_grad_enabled(False)
r = torch.from_numpy(np.fromfile(sys.argv[1], dtype=np.int16, count=880 * 12000).reshape(-1, 880).copy()); n = Net('meta.json'); n.eval(); L = n.feat.L; act = r[:, 13:16]
bad = sum((n.evaluate(r[i:i + 512], act[i:i + 512])[0] < -1e6).sum().item() for i in range(0, len(r), 512)); print('illegal moves:', bad, 'of', len(r)); assert bad == 0
x = n.feat(r[:3000]); assert all(torch.isfinite(x[k]).all() for k in ('P', 'T', 'G', 'rel'))
a, l, _ = n.act(r[:2048]); gap = (l - n.evaluate(r[:2048], a)[0]).abs().max().item(); print('play/train gap:', gap); assert gap < 1e-3
q = r[:512].clone(); up = lambda z: torch.where(z >= 0, (z + 2) % 6, z); q[:, L['seat']] = up(q[:, L['seat']]); q[:, L['o']:L['o'] + 42] = up(q[:, L['o']:L['o'] + 42])
for k, w in (('cards', 6), ('hit', 36), ('brk', 36), ('sty', 24), ('kp', 36), ('kr', 36), ('kl', 36), ('kb', 36), ('ks', 36), ('gw', 6), ('sav', 6), ('esc', 6), ('why', 6), ('enc', 6), ('resp', 6), ('pas', 6), ('dry', 6), ('s5', 6), ('s10', 6), *((k, 36) for k in ('un', 'fo', 'ub', 'fe', 'ef', 'ew', 'ea', 'ec', 'em', 'lo'))):
    z = q[:, L[k]:L[k] + w].clone(); q[:, L[k]:L[k] + w] = (torch.roll(z.view(-1, 6, 6), (2, 2), (1, 2)) if w == 36 else torch.roll(z.view(-1, 6, w // 6), 2, 1)).reshape(-1, w)
for k in ('ct', 'cp', 'bt', 'bp', 'bl'): q[:, L[k]] = up(q[:, L[k]])
v0, v1 = n.evaluate(r[:512], act[:512]), n.evaluate(q, act[:512]); gap = max((v0[0] - v1[0]).abs().max().item(), (v0[2] - v1[2]).abs().max().item()); print('seat gap:', gap); assert gap < 1e-3
ref = n.body(r[:256]) and n(r[:256])[1]; d = n.evaluate(r[:256], act[:256], ref)[3].abs().max().item(); print('distance from itself:', d); assert d < 1e-4
print('all good')
