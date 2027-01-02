import json,sys,collections,statistics as st
G=[json.loads(l) for l in open(sys.argv[1])]; m=lambda x:round(sum(x)/max(1,len(x)),2)
print('games',len(G),'length mean',m([g['len'] for g in G]),'median',st.median([g['len'] for g in G]),'unfinished',sum(g['stale'] for g in G))
for k in range(1,6): x=[g['kills'][k-1][0] for g in G if len(g['kills'])>=k]; print(f'knockout {k}: median round',st.median(x) if x else '-',f'({len(x)})',end=' | ')
print()
for nm,f in (('5-6',lambda a:a>=5),('4',lambda a:a==4),('3',lambda a:a==3),('2',lambda a:a==2)):
    T=[t for g in G for t in g['turns'] if f(t[1]) and t[0]>=2]; 
    if not T: continue
    S=[s for g in G for s in g['spells'] if f(s[2]) and s[1]>0]
    print(f'{nm} alive: destroyed/turn {m([t[3] for t in T])} of income {m([t[2] for t in T])}, share of table destroyed a turn {m([100*t[3]/max(1,t[7]) for t in T])}%, net land {m([t[4] for t in T])}, big turns (6+ land) {m([100*(t[4]>=6) for t in T])}%, no attack {m([100*(1-t[5]) for t in T])}%, card {m([100*t[6] for t in T])}%, bonus spells mean {m([s[1] for s in S])} median {st.median([s[1] for s in S]) if S else "-"} ({len(S)})')
print('table troops at end of round:',{r:round(m([g['rounds'][r][1] for g in G if len(g['rounds'])>r])) for r in (2,4,5,9,11,15,20,30,50,80)},'share moved a round r2-20',m([100*x[3] for g in G for x in g['rounds'] if 2<=x[0]<=20]),'%')
K=[k for g in G for k in g['kills'] if k[1]>2]; print('knockouts with 3+ left: killer share',m([100*k[2]/k[4] for k in K]),'victim share',m([100*k[3]/k[4] for k in K]),'killer/victim',m([k[2]/max(1,k[3]) for k in K]),'killer troops spent',m([k[5] for k in K]),'victim troops',m([k[3] for k in K]))

em=collections.Counter()
for g in G: em.update(g.get('em',{}))
nt=sum(len(g['turns']) for g in G); print('emotes a turn',round(sum(em.values())/nt,2),{k:round(v/len(G),1) for k,v in em.most_common()})

S=[s for g in G for s in g.get('sets',[])]
for v in (10,8,6,4): x=[s for s in S if s[1]==v]; print(f'{v} sets, a choice {len(x)} times: kept back {m([100*(1-s[3]) for s in x])}%', {n:f"{sum(1-s[3] for s in x if s[2]==n)}/{sum(s[2]==n for s in x)}" for n in (3,4)})

for k in sorted({s[0] for g in G for s in g.get('slow',[])}): x=[s for g in G for s in g.get('slow',[]) if s[0]==k]; print(f'{k}: slow rolled on {len(x)} turns, said something about it {m([100*s[3] for s in x])}%')
wy=collections.Counter()
for g in G: wy.update(g.get('why',{}))
if wy: print('said with a reason:',dict(wy.most_common()))
