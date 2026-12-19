(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const pointerEffects = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  const easing = 'cubic-bezier(.2,.75,.25,1)';
  const amounts = new Map();
  let amountFrame = 0;
  let panelAnimation;
  const rowAnimations = new WeakMap();

  function updateAmounts(time) {
    amountFrame = 0;
    for (const [node, state] of amounts) {
      if (!node.isConnected) {
        amounts.delete(node);
      } else if (state.current !== state.target) {
        const progress = reduced.matches ? 1 : Math.min(1, (time - state.start) / 240);
        state.current = progress === 1 ? state.target :
          Math.round(state.from + (state.target - state.from) * (1 - (1 - progress) ** 3));
        node.textContent = state.format(state.current);
        if (progress < 1 && state.current !== state.target && !amountFrame) {
          amountFrame = requestAnimationFrame(updateAmounts);
        }
      }
    }
  }

  function amount(node, value, format, masked = false) {
    const previous = amounts.get(node);
    if (masked || !previous || reduced.matches || !node.getClientRects().length) {
      amounts.delete(node);
      node.textContent = masked ? '••••••원' : format(value);
      if (!masked) amounts.set(node, { current: value, target: value, format });
      return;
    }
    if (previous.target === value) return;
    amounts.set(node, {
      current: previous.current, target: value, from: previous.current, start: performance.now(), format
    });
    if (!amountFrame) amountFrame = requestAnimationFrame(updateAmounts);
  }
  reduced.addEventListener('change', () => {
    if (!reduced.matches) return;
    updateAmounts(performance.now());
    panelAnimation?.cancel();
    document.querySelectorAll('.expense,.income-row').forEach(row => rowAnimations.get(row)?.cancel());
  });

  function tabPanel(panel, direction, previousPanel) {
    const previousOffset = panelAnimation && previousPanel ?
      new DOMMatrixReadOnly(getComputedStyle(previousPanel).transform).m41 : 0;
    panelAnimation?.cancel();
    if (reduced.matches || !direction) return;
    const offset = previousOffset && Math.sign(previousOffset) !== direction ?
      previousOffset - Math.sign(previousOffset) * 25 : direction * 25;
    panelAnimation = panel.animate(
      [{ opacity: .75, transform: 'translateX(' + offset + 'px)' }, { opacity: 1, transform: 'none' }],
      { duration: 280, easing }
    );
    const animation = panelAnimation;
    animation.onfinish = () => { if (panelAnimation === animation) panelAnimation = null; };
  }

  function positions(list) {
    if (reduced.matches || !list.getClientRects().length) return null;
    return new Map([...list.querySelectorAll('[data-row]')].map(row => [
      row.dataset.row, row.getBoundingClientRect().top
    ]));
  }

  function moveRows(list, before) {
    if (!before) return;
    const rows = [...list.querySelectorAll('[data-row]')];
    rows.forEach(row => rowAnimations.get(row)?.cancel());
    const changes = rows.map(row => [row, row.getBoundingClientRect().top, before.get(row.dataset.row)]);
    for (const [row, current, previous] of changes) {
      if (current === previous) continue;
      const frames = previous === undefined ? [{opacity: 0}, {opacity: 1}] :
        [{transform: 'translateY(' + (previous - current) + 'px)'}, {transform: 'none'}];
      rowAnimations.set(row, row.animate(frames, {duration: 220, easing}));
    }
  }

  const pending = [];
  function refreshUndo() {
    const notice = document.getElementById('undoNotice');
    const item = pending.at(-1);
    notice.classList.toggle('hidden', !item);
    document.getElementById('undoMessage').textContent = item ? item.message : '';
  }
  function removeUndo(item) {
    const index = pending.indexOf(item);
    if (index < 0) return;
    pending.splice(index, 1);
    clearTimeout(item.timer);
    refreshUndo();
  }
  function offerUndo(message, restore, focus) {
    const item = { message, restore, focus, expires: performance.now() + 5000 };
    item.timer = setTimeout(() => removeUndo(item), 5000);
    pending.push(item);
    refreshUndo();
  }
  function clearUndo() {
    pending.splice(0).forEach(item => clearTimeout(item.timer));
    refreshUndo();
  }
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('undoButton').onclick = () => {
      const item = pending.at(-1);
      if (!item) return;
      if (performance.now() >= item.expires) { removeUndo(item); return; }
      if (item.restore()) {
        removeUndo(item);
        if (!pending.length) item.focus?.();
      }
    };
  });

  function restorePosition(items, item, nextId, previousId, index) {
    const next = items.findIndex(x => x.id === nextId);
    const previous = items.findIndex(x => x.id === previousId);
    const position = next >= 0 ? next : previous >= 0 ? previous + 1 : Math.min(index, items.length);
    return [...items.slice(0, position), item, ...items.slice(position)];
  }

  function reorderList(list, commit) {
    let drag;
    function move(row, target, after) {
      if (!target || row === target || (after ? target.nextElementSibling : target.previousElementSibling) === row) return false;
      const before = positions(list);
      if (after) target.after(row); else target.before(row);
      moveRows(list, before);
      return true;
    }
    function finish(accept) {
      if (!drag) return;
      const state = drag;
      drag = null;
      state.row.classList.remove('is-dragging');
      if (list.hasPointerCapture(state.id)) list.releasePointerCapture(state.id);
      if (state.changed && state.row.isConnected) commit(accept ? [...list.querySelectorAll('[data-row]')].map(row => row.dataset.row) : null);
    }
    list.addEventListener('pointerdown', event => {
      const handle = event.target.closest('.expense-drag');
      if (!handle || drag || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      drag = { id: event.pointerId, row: handle.closest('[data-row]'), start: event.clientY, changed: false };
      list.setPointerCapture(event.pointerId);
    });
    list.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId || (!drag.changed && Math.abs(event.clientY - drag.start) < 5)) return;
      const row = drag.row;
      row.classList.add('is-dragging');
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-row]');
      if (target?.parentElement !== list || target === row) return;
      // Use the layout midpoint even while a neighbouring row is still moving.
      const rect = target.getBoundingClientRect();
      const offset = new DOMMatrixReadOnly(getComputedStyle(target).transform).m42;
      drag.changed = move(row, target, event.clientY > rect.top - offset + rect.height / 2) || drag.changed;
    });
    list.addEventListener('pointerup', event => { if (drag?.id === event.pointerId) finish(true); });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      list.addEventListener(type, event => { if (drag?.id === event.pointerId) finish(false); });
    }
    list.addEventListener('keydown', event => {
      const handle = event.target.closest('.expense-drag');
      if (!handle || drag || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const row = handle.closest('[data-row]');
      const down = event.key === 'ArrowDown';
      const target = down ? row.nextElementSibling : row.previousElementSibling;
      if (move(row, target, down)) commit([...list.querySelectorAll('[data-row]')].map(item => item.dataset.row), row.dataset.row);
    });
  }

  const lightSelector = '.card,.income-card,.income-home-card,.primary,.finance-link';
  let hover, pointer, pointerFrame = 0;
  function clearLight() {
    if (!hover) return;
    hover.classList.remove('motion-light');
    hover.style.removeProperty('--magnet-x');
    hover.style.removeProperty('--magnet-y');
    hover = null;
  }
  pointerEffects.addEventListener('change', clearLight);
  document.addEventListener('pointermove', event => {
    if (!pointerEffects.matches || event.pointerType !== 'mouse') return;
    pointer = event;
    if (pointerFrame) return;
    pointerFrame = requestAnimationFrame(() => {
      pointerFrame = 0;
      if (!pointerEffects.matches) return;
      const next = pointer.target.closest(lightSelector);
      if (next !== hover) clearLight();
      if (!next?.isConnected) return;
      hover = next;
      const bounds = hover.getBoundingClientRect();
      const x = pointer.clientX - bounds.left;
      const y = pointer.clientY - bounds.top;
      hover.style.setProperty('--light-x', x + 'px');
      hover.style.setProperty('--light-y', y + 'px');
      if (hover.matches('.primary:not(:disabled)')) {
        hover.style.setProperty('--magnet-x', 6 * (x / bounds.width - .5) + 'px');
        hover.style.setProperty('--magnet-y', 6 * (y / bounds.height - .5) + 'px');
      }
      hover.classList.add('motion-light');
    });
  }, {passive: true});
  document.documentElement.addEventListener('pointerleave', () => {
    cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    clearLight();
  });
  window.addEventListener('blur', clearLight);

  window.fixedInteractions = {amount, tabPanel, positions, moveRows, offerUndo, clearUndo, restorePosition, reorderList};
})();
