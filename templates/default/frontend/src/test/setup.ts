// Browsers mark a cancelled animation's `finished` rejection as handled; happy-dom doesn't,
// and pui cancels many.
if (typeof Element !== "undefined" && Element.prototype.animate) {
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    const animation = animate.apply(this, args);
    animation.finished.catch(() => {});
    return animation;
  };
}
