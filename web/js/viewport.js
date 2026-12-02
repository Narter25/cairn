// Keeps the layout glued to the *visible* area when the on-screen keyboard opens.
// Android Chrome resizes the page itself (`interactive-widget=resizes-content`); iOS Safari only shrinks the visual
// viewport, so we mirror its height into `--vvh` and its offset into `--vvt`, and mark `html.kb-open` while a keyboard is up.
const vv = window.visualViewport;
const root = document.documentElement;

if (vv) {
  let raf = 0;
  const apply = () => {
    raf = 0;
    if (vv.scale > 1.02) return;                       // the person is pinch-zooming: leave the layout alone
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    const open = kb > 90;
    root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
    root.style.setProperty('--vvt', open ? `${Math.round(vv.offsetTop)}px` : '0px');
    root.classList.toggle('kb-open', open);
    if (open && window.scrollY) window.scrollTo(0, 0);
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  window.addEventListener('orientationchange', () => setTimeout(schedule, 250));
  apply();
}
