'use strict';
// Driver mouse coordinates can round to whole CSS pixels even when the SVG midpoint is fractional.
module.exports = async function moveToSvgPoint(page, point) {
  await page.mouse.move(point.x, point.y);
  await page.evaluate(({x, y}) => {
    const target = document.elementFromPoint(x, y);
    if (!target) throw new Error('The SVG position is outside the viewport');
    target.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, pointerType: 'mouse', pointerId: 1, isPrimary: true, clientX: x, clientY: y,
    }));
  }, point);
};
