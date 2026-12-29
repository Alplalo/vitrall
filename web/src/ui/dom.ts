// DOM helpers shared by the view and the `vitrall check` scenario.

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export const nextFrames = (n: number) => new Promise<void>((resolve) => {
  let k = 0;
  const tick = () => (++k >= n ? resolve() : requestAnimationFrame(tick));
  requestAnimationFrame(tick);
});
export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
