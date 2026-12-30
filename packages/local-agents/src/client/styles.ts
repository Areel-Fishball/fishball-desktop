/** The panel's CSS. The build ships one script and no stylesheet, so React adds this to the page. DSH tokens only. */
export const STYLES = `
.fla-root { container: fla / inline-size; display: flex; flex: 1; min-width: 0; min-height: 0; overflow: hidden;
  color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 14px; line-height: 1.6; }
.fla-root h1, .fla-root h2, .fla-root h4, .fla-state p, .fla-heading p, .fla-muted { margin: 0; }
.fla-root ul:where(.fla-rows ul) { list-style: none; margin: 0; padding: 0; }
.fla-root button:focus-visible, .fla-scroll:focus-visible, .fla-plain:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }

.fla-side { display: flex; flex: 0 0 300px; flex-direction: column; min-width: 0; min-height: 0; border-right: .5px solid var(--dsw-alias-border-l3); }
.fla-main { position: relative; display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
.fla-title { display: flex; align-items: center; gap: 8px; padding: 20px 16px 12px; }
.fla-title h1 { font-size: 20px; line-height: 28px; font-weight: 500; }
[data-platform='darwin'] .fla-title { padding-top: calc(8px + var(--dsh-frame-top-clearance, 12px)); }

.fla-list { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.fla-search { position: relative; margin: 0 16px 10px; color: var(--dsw-alias-label-tertiary); }
.fla-search > span { box-sizing: border-box; width: 100%; padding-right: 30px; }
.fla-search > button { position: absolute; top: 4px; right: 4px; display: grid; place-items: center; width: 24px; height: 24px; border: 0; padding: 0;
  border-radius: var(--dsw-radius-sm); color: inherit; background: none; cursor: pointer; }
.fla-filter { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px 10px; }
.fla-rows { flex: 1; min-height: 0; overflow-y: auto; padding: 0 8px 16px; transition: opacity 100ms ease; }
.fla-rows[aria-busy='true'] ul { opacity: .5; }
.fla-row { display: flex; flex-direction: column; gap: 2px; box-sizing: border-box; width: 100%; padding: 8px; border: 0; border-radius: var(--dsw-radius-md);
  text-align: start; font: inherit; color: inherit; background: none; cursor: pointer; content-visibility: auto; contain-intrinsic-size: auto 58px; }
.fla-row[aria-current] { background: var(--dsw-alias-interactive-bg-active); }
.fla-rowTitle, .fla-rowMeta { display: flex; align-items: center; gap: 8px; min-width: 0; }
.fla-rowTitle > :first-child { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fla-rowMeta { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
.fla-row[aria-current] .fla-rowMeta { color: var(--dsw-alias-label-secondary); }
.fla-rowMeta time { margin-inline-start: auto; }
.fla-folder { overflow: hidden; text-overflow: ellipsis; }
.fla-live { display: inline-flex; flex: none; align-items: center; gap: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.fla-expand, .fla-more, .fla-link { border: 0; font: inherit; font-size: 12px; color: var(--dsw-alias-label-secondary); background: none; cursor: pointer; }
.fla-expand { display: flex; align-items: center; gap: 4px; margin-inline-start: 4px; padding: 2px 4px; border-radius: var(--dsw-radius-sm); }
.fla-expand:disabled { cursor: default; }
.fla-nested { margin-inline-start: 12px !important; border-inline-start: 1px solid var(--dsw-alias-border-l2); padding-inline-start: 4px !important; }
.fla-more { display: block; width: 100%; padding: 10px; border-radius: var(--dsw-radius-md); }
.fla-link { padding: 4px 0; text-decoration: underline; text-underline-offset: 2px; }
@media (hover: hover) {
  .fla-row:hover:not([aria-current]), .fla-expand:hover:enabled, .fla-more:hover { background: var(--dsw-alias-interactive-bg-hover); }
}

.fla-state { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 32px 20px; text-align: center;
  color: var(--dsw-alias-label-secondary); }
.fla-state strong { font-weight: 500; }
.fla-state p { max-width: 320px; font-size: 13px; color: var(--dsw-alias-label-tertiary); }

.fla-header { display: flex; align-items: center; gap: 12px; padding: 12px 20px; border-bottom: .5px solid var(--dsw-alias-border-l3); }
.fla-heading { flex: 1; min-width: 0; }
.fla-heading h2, .fla-heading p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fla-heading h2 { font-size: 14px; line-height: 22px; font-weight: 500; }
.fla-heading p { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.fla-back.fla-back { display: none; }

.fla-timeline { position: relative; flex: 1; min-height: 0; }
.fla-scroll { box-sizing: border-box; height: 100%; overflow-x: hidden; overflow-y: auto; overflow-anchor: none; padding: 0 20px 32px; }
.fla-top { display: flex; align-items: center; justify-content: center; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.fla-message { display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; max-width: 760px; margin: 0 auto; padding: 6px 0; overflow-wrap: anywhere; }
.fla-message > * { min-width: 0; max-width: 100%; }
.fla-message > header { display: flex; gap: 8px; padding-top: 10px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.fla-message > header span { font-weight: 500; color: var(--dsw-alias-label-secondary); }
.fla-message[data-role='user'] { align-items: flex-end; }
.fla-message .fla-bubble { max-width: 85%; box-sizing: border-box; }
.fla-bubble .fla-link { display: block; }
.fla-notice { align-self: center; padding: 2px 12px; font-size: 12px; text-align: center; white-space: pre-wrap; color: var(--dsw-alias-label-tertiary); }
.fla-image { color: var(--dsw-alias-label-tertiary); border: 1px dashed var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); padding: 0 6px; font-size: 12px; }
.fla-thinking { padding-inline-start: 22px; color: var(--dsw-alias-label-secondary); }

.fla-card { box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.fla-card > [data-disclosure-header] { padding: 5px 10px; }
.fla-cardText { flex: 1; min-width: 0; }
.fla-cardLine { display: flex; align-items: center; gap: 8px; min-width: 0; }
.fla-cardTitle { max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; color: var(--dsw-alias-label-primary); }
.fla-summary { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 12px/20px var(--ds-font-family-code); }
.fla-cardBody { display: flex; flex-direction: column; gap: 12px; padding: 8px 12px 12px; border-top: 1px solid var(--dsw-alias-border-l2); }
.fla-section { min-width: 0; }
.fla-section h4 { margin-bottom: 4px; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.fla-code.fla-code { margin: 0; max-height: 420px; overflow: auto; }
.fla-path { margin: 4px 0; font: 12px/18px var(--ds-font-family-code); color: var(--dsw-alias-label-secondary); }
.fla-plain { max-height: 420px; margin: 0; overflow: auto; white-space: pre-wrap; font: 12px/18px var(--ds-font-family-code); }
.fla-muted { font-size: 12px; color: var(--dsw-alias-label-tertiary); }

.fla-float { position: absolute; inset: auto 0 16px; display: flex; flex-direction: column; align-items: center; gap: 8px; pointer-events: none; }
.fla-float > * { pointer-events: auto; }
.fla-latest.fla-latest { border-radius: 999px; background: var(--dsw-alias-bg-overlay); box-shadow: 0 2px 8px rgb(0 0 0 / .12); }
.fla-toast { padding: 4px 12px; border-radius: 999px; font-size: 12px; color: var(--dsw-alias-toast-label); background: var(--dsw-alias-toast-bg); }
.fla-toast .fla-link { margin-inline-start: 6px; color: var(--dsw-alias-toast-action); }

@container fla (max-width: 720px) {
  .fla-side { flex: 1; border-right: 0; }
  .fla-main, [data-open] > .fla-side { display: none; }
  [data-open] > .fla-main { display: flex; }
  .fla-back.fla-back { display: inline-flex; }
  .fla-header, .fla-scroll { padding-inline: 14px; }
}
/* In phone-sized windows fishball-core turns the closed sidebar into a 44px bar over the bottom, and makes room for it on its own page only. */
@media (max-width: 480px) { [data-sidebar-collapsed] .fla-root { padding-bottom: 44px; } }
@media (prefers-reduced-motion: reduce) { .fla-rows { transition: none; } }
`
