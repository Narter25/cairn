// Some keyboards shrink the whole layout (WebView, Chrome), others only the visible area (Safari).
// Use the visual viewport for geometry and a single keyboard state for the composer and navigation.
const vv = window.visualViewport;
const root = document.documentElement;
const touch = matchMedia('(pointer: coarse)');
const editable = n => n && !n.readOnly && (n.isContentEditable || n.tagName === 'TEXTAREA' ||
  (n.tagName === 'INPUT' && !/^(button|checkbox|radio|range|submit|reset|file|color|image)$/i.test(n.type)));
let tall = innerHeight, width = innerWidth, height = 0, open = false, frame = 0;

function apply() {
  frame = 0;
  if (vv?.scale > 1.02) return;                        // do not move the layout under a pinch gesture
  const resized = innerWidth !== width;
  if (resized) { width = innerWidth; tall = innerHeight; }
  const editing = touch.matches && editable(document.activeElement);
  if (!editing && !open) tall = innerHeight;
  tall = Math.max(tall, innerHeight);
  const next = Math.round(vv?.height || innerHeight);
  const shown = innerHeight - next > 90 || ((editing || open) && tall - innerHeight > 120);

  // Follow continuous IME frames directly. Only ease a single abrupt change, including dismissal after blur.
  if (height !== next || resized) {
    const step = !resized && height > 0 && Math.abs(next - height) > 90 && (shown || open);
    root.classList.toggle('kb-step', step);
    root.style.setProperty('--vvh', `${next}px`);
    height = next;
  }
  open = shown;
  root.style.setProperty('--vvt', open ? `${Math.round(vv?.offsetTop || 0)}px` : '0px');
  root.classList.toggle('kb-open', open);
  if (open && window.scrollY) window.scrollTo(0, 0);
}

const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
vv?.addEventListener('resize', schedule);
vv?.addEventListener('scroll', schedule);
window.addEventListener('resize', schedule);
window.addEventListener('orientationchange', () => setTimeout(schedule, 250));
document.addEventListener('focusin', schedule);
document.addEventListener('focusout', schedule);
apply();
