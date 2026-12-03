const spaceProperty = "--game-collapse-space";
type ScrollSnapshot = { element: HTMLElement; top: number; height: number; offset: number };

export function keepGameCollapseScroll(workspace: HTMLElement) {
  const retained = new Map<HTMLElement, number>();
  let frame = 0;

  function setSpace(element: HTMLElement, size: number) {
    if ((retained.get(element) ?? 0) === size) return;
    if (size > 0) {
      retained.set(element, size);
      element.dataset.gameCollapseSpace = "";
      element.style.setProperty(spaceProperty, size + "px");
    } else {
      retained.delete(element);
      delete element.dataset.gameCollapseSpace;
      element.style.removeProperty(spaceProperty);
    }
  }

  function clearSpace() {
    for (const element of retained.keys()) setSpace(element, 0);
  }

  function keepHeading(heading: HTMLElement) {
    const headingY = heading.getBoundingClientRect().top;
    const sticky = getComputedStyle(heading).position === "sticky";
    const panes: ScrollSnapshot[] = [];
    for (let element = heading.parentElement; element && workspace.contains(element); element = element.parentElement) {
      if ((element.scrollTop > 0 || retained.has(element)) && /^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY)) {
        panes.push({ element, top: element.scrollTop, height: element.scrollHeight, offset: headingY - element.getBoundingClientRect().top });
      }
    }
    if (!panes.length) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!workspace.contains(heading) || !heading.getClientRects().length) return;
      for (const { element, top, height, offset } of panes) {
        const previousSpace = retained.get(element) ?? 0;
        const movement = heading.getBoundingClientRect().top - element.getBoundingClientRect().top - offset;
        if (!previousSpace && element.scrollHeight >= height && Math.abs(element.scrollTop - top) < 1 && Math.abs(movement) < 1) continue;
        const wanted = Math.max(0, sticky ? top : element.scrollTop + movement / element.currentCSSZoom);
        if (previousSpace || wanted > element.scrollHeight - element.clientHeight) {
          // A viewport-sized probe also measures the content when the folded pane underfills it.
          const probe = element.clientHeight + 1;
          setSpace(element, probe);
          const naturalMax = element.scrollHeight - element.clientHeight - probe;
          setSpace(element, wanted > 0 ? Math.max(0, Math.ceil(wanted - naturalMax)) : 0);
        }
        if (Math.abs(element.scrollTop - wanted) >= 1) element.scrollTop = wanted;
      }
    });
  }

  function click(event: MouseEvent) {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(".unity-step-tab:not(.is-selected)")) {
      cancelAnimationFrame(frame);
      frame = 0;
      clearSpace();
      return;
    }
    const heading = event.target.closest<HTMLElement>("summary, button[aria-expanded]:not([aria-haspopup])");
    if (!heading) return;
    if (heading.tagName === "SUMMARY" && event.target.closest("button, input, select, a[href], label")) return;
    keepHeading(heading);
  }

  function keydown(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (!(event.target instanceof HTMLElement)) return;
    if (event.target.matches("details[data-image-group] > summary, summary[data-mosaic-group]")) keepHeading(event.target);
  }

  function scroll(event: Event) {
    if (frame || !(event.target instanceof HTMLElement)) return;
    const element = event.target;
    const space = retained.get(element);
    if (!space) return;
    const naturalMax = element.scrollHeight - element.clientHeight - space;
    const needed = element.scrollTop <= 0 ? 0 : Math.max(0, Math.ceil(element.scrollTop - naturalMax));
    setSpace(element, Math.min(space, needed));
  }

  workspace.addEventListener("click", click, true);
  workspace.addEventListener("keydown", keydown, true);
  workspace.addEventListener("scroll", scroll, true);
  return () => {
    cancelAnimationFrame(frame);
    workspace.removeEventListener("click", click, true);
    workspace.removeEventListener("keydown", keydown, true);
    workspace.removeEventListener("scroll", scroll, true);
    clearSpace();
  };
}
