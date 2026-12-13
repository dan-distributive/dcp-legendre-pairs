#!/usr/bin/env python3
# @file brute-parents.py  Brute-force parent-pair classes for small p, with no reductions at all.
# @author Dan Desjardins (with Claude)
# @date 2026-11-17
# Why: independent check of lp9c (canonical rows, n3 split, invariant keys): every A row x every B row,
# exact PAF join, least images. p = 5 gives 79 classes, as `lp9c` does. Usage: python3 brute-parents.py 5
import sys, itertools, cmath, math
p=int(sys.argv[1]); M=3*p; L=9*p
chi=[0]*p
for x in range(1,p): chi[x*x%p]=1
chi=[0]+[1 if chi[r] else -1 for r in range(1,p)]
v=[-3,-1,1,3]
def opts(s): return [t for t in itertools.product(v,repeat=3) if sum(t)==s]
def rows(sign):
    cols=[opts(1)]+[opts(3*sign*chi[r]) for r in range(1,p)]
    pos=[[None]*3 for _ in range(p)]
    for j in range(M): pos[j%p][j%3]=j
    for combo in itertools.product(*cols):
        X=[0]*M
        for r,t3 in enumerate(combo):
            for t in range(3): X[pos[r][t]]=t3[t]
        ok=True
        for k in range(1,(M-1)//2+1):
            if k%3==0: continue
            d=sum(X[j]*cmath.exp(2j*math.pi*k*j/M) for j in range(M))
            if abs(d)**2>2*L+2+1e-6: ok=False;break
        if ok: yield X
def paf(X): return tuple(sum(X[i]*X[(i+s)%M] for i in range(M)) for s in range(M))
T=tuple([2*L-4]+[-6]*(M-1))
A={}
for X in rows(1): A.setdefault(paf(X),[]).append(X)
pairs=[]
for Y in rows(-1):
    k=tuple(T[s]-paf(Y)[s] for s in range(M))
    for X in A.get(k,[]): pairs.append((X,Y))
enc=lambda x:"abcd"[(x+3)//2]
def least(X,Y):
    best=None
    for w in range(1,M):
        if math.gcd(w,M)!=1: continue
        sw=chi[w%p]<0
        for r1 in (0,1):
          for r2 in (0,1):
            for c1 in range(3):
              for c2 in range(3):
                xs="".join(enc(X[(w*((M-j) if r1 else j)+c1*p)%M]) for j in range(M))
                ys="".join(enc(Y[(w*((M-j) if r2 else j)+c2*p)%M]) for j in range(M))
                cur=(ys+" "+xs) if sw else (xs+" "+ys)
                if best is None or cur<best: best=cur
    return best
cls=set(least(X,Y) for X,Y in pairs)
print("raw pairs",len(pairs),"classes",len(cls))
open(f"brute{p}.txt","w").write("\n".join(sorted(cls))+"\n")
