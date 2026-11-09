<div align="center">

# Paws & Robbers

<img src="assets/tile.png" alt="Paws & Robbers — Spin Slaughter" width="420" />

**A 5×4 ways-pays heist slot from [Spin Slaughter](https://stake.us/casino/games/spinslaughter-paws-and-robbers).**
*Small paws. Big scores.*

### Play Paws and Robbers

**[Play on Stake.us](https://stake.us/casino/games/spinslaughter-paws-and-robbers) · [Play on Stake.com](https://stake.com/casino/games/spinslaughter-paws-and-robbers)**

[All Spin Slaughter games](https://stake.us/casino/group/spin-slaughter) · [Source catalogue](https://github.com/chaosxcode/spin-slaughter) · [Ask me on X](https://x.com/SpinSlaughter)

</div>

---

## About

**Paws & Robbers** is a cute-but-sharp caper set in a golden-hour candy-city — **Sunset Heights**, where a crew of animal thieves cracks the **Big Sugar Bank**. It's a **5×4 ways-pays** slot (**1,024 ways**) with a **Vault Respin** hold-and-win, scatter free spins, and a bonus buy. The crew *is* the maths: raccoon **Rocco** is the Wild and the free-spins multiplier avatar, while special vault coins — **Collector**, **Payer**, **Doubler** — and **Medal** jackpots resolve in a fixed order each respin to build the big "nuclear" combos.

It's a **social-casino** title — play is in Stake Cash / Gold Coins (`SC` / `GC`), no real-money wagering.

## Gameplay

![Paws & Robbers — the 5×4 heist board with Rocco the raccoon and the golden-hour skyline](assets/screenshot.png)

## Game facts

| | |
|---|---|
| **Grid** | 5×4, **1,024 ways** |
| **Core features** | **Vault Respin** hold-and-win · scatter Free Spins · bonus buy (~100×) |
| **Vault coins** | Collector · Payer · Doubler (resolve → double → pay → collect) · Medal jackpots |
| **RTP** | 96.5% |
| **Max win** | 10,000×+ |
| **Volatility** | Medium-high |
| **Currency** | Social — `SC` / `GC` |
| **Studio** | Spin Slaughter |

## Tech

**Frontend** — [PixiJS v8](https://pixijs.com) + [GSAP](https://gsap.com) + TypeScript + Vite, single-page (`index.html`) entry, social-mode compliant. A swappable **Actor** interface lets the star (and crew) re-skin without touching the maths.

**Math** — Python engine (Stake Engine `math-sdk` lineage): 96.5% RTP, deterministic respin resolution documented for certification.

## Repository layout

```
frontend/   PixiJS + GSAP + TS + Vite game source (game/)
math/        Python math model source
assets/      cover art
```

> **Note:** this repo holds **source only**. Built bundles, `node_modules`, Python virtualenvs,
> and the generated math data (multi-GB book/lookup files) are intentionally excluded — the
> live game runs on Stake's RGS.

---

<div align="center">
<sub>© Spin Slaughter. Paws & Robbers is a social-casino game published on Stake. This repository contains game source for reference; it is not a standalone playable build.</sub>
</div>


## Open source for the next builder

I'm sharing this frontend and math source because practical Stake game examples were hard to find when I started. I want the next beginner to have a real project to learn from.

If you enjoy the game, please share it. If the code helps, star the repo or send it to someone learning. Questions? Reach me on [@SpinSlaughter](https://x.com/SpinSlaughter); I'm happy to help where I can.
