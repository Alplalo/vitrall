// Report key: inspector_layout, checked by tools/gate_checks/inspector_layout.py.
// The inspector beside the view: in each skin (taller, the one skin), with `ui layout default` (the
// check's own layout is put back afterwards) at the check's window size:
// - `initial`: whether the panel is shown, and the rects of #view (the canvas), #inspector and the Style panel
//   (#inspector-item, with its hidden attribute);
// - `opened`: the Style tab opened (#tab-item clicked, as a person would, unless it shows already), once the layout has
//   settled, the same;
// - `after_click`: mousedown, mouseup and click dispatched at the centre of #view, on the element there (as a click
//   there would reach it), then 4 frames: the same, and the element the events went to.
// It runs after the fit step and before the light step, and logs no step. The mouse events are not pointer events, so
// nothing is picked. It leaves the page as it found it: the skin, layout, dock and panel (its tab),
// the scene, and the selection field, its result line, the console's input, the echo, the scene menu and the
// status line.
import { nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { inspectorNow, nameOf, type Rect, rectOfId, restoreInspector, settle, settled, SKINS, useLayout, useSkin,
  withPageRestored } from "./page_state.ts";

/** The layout measured. */
const LAYOUT = "default";
/** Frames waited after the click on the view. */
const AFTER_CLICK_FRAMES = 4;

/** The inspector and the view at one moment. */
export interface InspectorMoment {
  /** Whether the panel is shown (body's data-right not off). */
  shown: boolean;
  view: Rect | null;
  inspector_rect: Rect | null;
  /** The Item panel: its rect and whether its hidden attribute is set (null: no such panel). */
  panel: Rect | null;
  panel_hidden: boolean | null;
}

export interface SkinInspector {
  initial: InspectorMoment;
  /** Whether #tab-item was clicked to open the Item tab. */
  clicked_tab: boolean;
  opened: InspectorMoment;
  /** The point clicked (client coordinates) and the element the mouse events went to. */
  click_at: [number, number] | null;
  click_target: string | null;
  after_click: InspectorMoment;
}

export interface InspectorLayout {
  layout: string;
  window: [number, number];
  skins: Record<string, SkinInspector>;
}

/** The inspector and the view now. */
function moment(): InspectorMoment {
  const body = document.body;
  const panel = document.getElementById("inspector-item");
  return { shown: body.dataset.right !== "off", view: rectOfId("view"),
    inspector_rect: rectOfId("inspector"), panel: rectOfId("inspector-item"),
    panel_hidden: panel ? panel.hidden !== false : null };
}

/** Whether the Item panel shows: not hidden, with a size. */
function itemShown(): boolean {
  const panel = document.getElementById("inspector-item");
  if (!panel || panel.hidden) return false;
  const r = panel.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** Dispatch mousedown, mouseup and click at the centre of the view, on the element there; returns where and on what. */
function clickView(): { at: [number, number] | null; target: string | null } {
  const view = document.getElementById("view");
  if (!view) return { at: null, target: null };
  const r = view.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const target = document.elementFromPoint(x, y) ?? view;
  for (const type of ["mousedown", "mouseup", "click"]) {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window,
      clientX: x, clientY: y, button: 0, buttons: type === "mousedown" ? 1 : 0, detail: 1 }));
  }
  return { at: [Math.round(x * 100) / 100, Math.round(y * 100) / 100], target: nameOf(target) };
}

/** Measure the inspector beside the view in every skin, before and after a click on the view; put the page back. */
export async function checkInspectorLayout(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed) return;
  ctx.report.inspector_layout = await withPageRestored(app, async (): Promise<InspectorLayout> => {
    const skins: Record<string, SkinInspector> = {};
    const found = inspectorNow();
    for (const skin of SKINS) {
      await useSkin(skin);
      await useLayout(LAYOUT);
      // Each skin starts from the inspector's tab and drawer as the step found them.
      await restoreInspector(found);
      await settle(`${skin}: the inspector as found`);
      const initial = await settled(moment, `${skin}: the inspector`);
      const tab = document.getElementById("tab-item");
      const clickedTab = tab !== null && !itemShown();
      if (clickedTab) tab.click();
      const opened = await settled(moment, `${skin}: the Item tab opened`);
      const click = clickView();
      await nextFrames(AFTER_CLICK_FRAMES);
      const afterClick = moment();
      skins[skin] = { initial, clicked_tab: clickedTab, opened, click_at: click.at, click_target: click.target,
        after_click: afterClick };
    }
    return { layout: LAYOUT, window: [window.innerWidth, window.innerHeight], skins };
  });
}
