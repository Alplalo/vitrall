// The left panel's Poses, there while a pose browser is open: the rows, in the order the menu of the heading says, the label
// of the pose shown, Frame and Keep this pose. It follows the Poses' events (and the Session's objects, for Keep this pose);
// a row and Keep this pose dispatch a command line.
// A row's title is in two parts, what all the poses' titles begin with alike and what tells this one from the others: the
// skin cuts the first before the second.
// The list is one stop of the Tab key, on the pose shown, which is always in sight in it; the arrows go through the poses as
// anywhere in the page (ui/keymap.ts), and the focus, when it is in the list, goes with the pose shown.
import { alikeUntil, poseLabel, type PoseOrder, poseOrder } from "../core/poses.ts";
import { keepRefusal, type PoseBrowser, type Poses } from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";
import { make } from "./popup.ts";

export interface PoseListOptions {
  /** The pose browser: the list follows its events, and its order menu and Frame act on it. */
  readonly poses: Poses;
  /** The session: Keep this pose is disabled while one of its objects holds the pose shown. */
  readonly session: Session;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
}

/**
 * Wire the panel's elements, found by their DOM ids, and subscribe them to the Poses; the order chosen in the menu is
 * given to the Poses at once.
 */
export function mountPoseList({ poses, session, dispatch }: PoseListOptions): void {
  const posesPanel = $("poses-panel");
  const poseOrderSelect = $<HTMLSelectElement>("pose-order");
  const poseListBox = $("pose-list");
  const poseText = $("pose-label");
  let rows: readonly HTMLButtonElement[] = [];

  /** Scroll the list, and nothing else, until the row of the pose shown is in it whole. */
  const reveal = () => {
    const row = rows.find((one) => one.tabIndex === 0);
    if (!row) return;
    const list = poseListBox.getBoundingClientRect(), { top, bottom } = row.getBoundingClientRect();
    if (top < list.top) poseListBox.scrollTop -= list.top - top;
    else if (bottom > list.bottom) poseListBox.scrollTop += bottom - list.bottom;
  };

  const showPose = (b: PoseBrowser, focused = poseListBox.contains(document.activeElement)) => {
    for (const row of rows) {
      const on = row.dataset.pose === String(b.shown);
      row.classList.toggle("on", on);
      row.setAttribute("aria-current", String(on));
      row.tabIndex = on ? 0 : -1;
      if (on && focused) row.focus({ preventScroll: true });
    }
    poseText.textContent = poseLabel(b.shown, b.list.count, b.list.poses[b.shown]);
    reveal();
  };

  const renderPoseRows = (b: PoseBrowser) => {
    const focused = poseListBox.contains(document.activeElement);
    const alike = alikeUntil(b.list.poses.map(({ title }) => title));
    rows = poseOrder(b.list.poses, poses.order).map((k) => {
      const pose = b.list.poses[k];
      const row = document.createElement("button");
      row.type = "button";
      row.dataset.pose = String(k);
      const title = make("span", "pose-title");
      title.append(make("span", "pose-alike", {}, pose.title.slice(0, alike)),
        make("span", "pose-own", {}, pose.title.slice(alike)));
      row.append(make("span", "pose-index", {}, String(k + 1)),
        make("span", "pose-score", {}, pose.score === null ? "–" : pose.score.toFixed(2)), title);
      row.onclick = () => dispatch(`pose ${k + 1}`); // poses count from 1 in the command, as the rows show them
      return row;
    });
    poseListBox.replaceChildren(...rows);
    showPose(b, focused);
  };

  poses.on("open", () => {
    posesPanel.hidden = false; // first: hidden, the list has no height to scroll in
    renderPoseRows(poses.browser!);
  });
  poses.on("drop", () => {
    rows = [];
    poseListBox.replaceChildren();
    poseText.textContent = "";
    posesPanel.hidden = true;
  });
  poses.on("pose", () => {
    showPose(poses.browser!);
  });
  poses.on("order", () => {
    if (poses.browser) renderPoseRows(poses.browser);
  });
  // The panel hidden and shown again: a pose shown meanwhile is brought in sight.
  new ResizeObserver(reveal).observe(poseListBox);

  poses.setOrder(poseOrderSelect.value as PoseOrder);
  poseOrderSelect.onchange = () => poses.setOrder(poseOrderSelect.value as PoseOrder);
  $("pose-frame").onclick = () => poses.frame();

  // Keep this pose: `pose add N` for the pose shown, through the console as the rows' lines; disabled while `pose add` would
  // refuse it (an object holds that pose, or has the name it would take), and with no browser open.
  const keepButton = $<HTMLButtonElement>("pose-keep");
  const syncKeep = () => {
    const b = poses.browser;
    keepButton.disabled = !b || keepRefusal(session.objects, b, b.shown) !== null;
  };
  for (const event of ["open", "drop", "pose"] as const) poses.on(event, syncKeep);
  session.on("objects", syncKeep);
  syncKeep();
  keepButton.onclick = () => {
    const b = poses.browser;
    if (b) dispatch(`pose add ${b.shown + 1}`);
  };
}
