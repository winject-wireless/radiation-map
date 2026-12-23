// The footer status line is wider than a phone. Instead of a hidden sideways
// scroll it moves back and forth when it does not fit: pause, slide to the end,
// pause, slide back. The stylesheet does the animation; this only measures.
export const SPEED = 40; // px per second while sliding
const MOVING = 0.76; // share of one cycle spent sliding (keyframes in style.css)

// Pixels the content sticks out of the box; 0 when it fits.
export function overflow(contentWidth, boxWidth) {
  return Math.max(0, Math.round(contentWidth - boxWidth));
}

// Seconds for one full cycle (there and back, with the pauses).
export function cycleSeconds(shift, speed = SPEED) {
  return (2 * shift) / speed / MOVING;
}

export function initMarquee(box, track) {
  const measure = () => {
    const shift = overflow(track.offsetWidth, box.clientWidth);
    box.dataset.marquee = shift > 0 ? "on" : "off";
    box.style.setProperty("--shift", shift + "px");
    box.style.setProperty("--cycle", cycleSeconds(shift).toFixed(2) + "s");
  };
  new ResizeObserver(measure).observe(box);
  new ResizeObserver(measure).observe(track);
  measure();
}
