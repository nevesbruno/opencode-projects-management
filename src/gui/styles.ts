export const styles = `
/* Wider content area, scoped to this plugin's visible settings page. */
.settings-content:has(.settings-panel:not([hidden]) .pp-page) {
  max-width: 1120px;
}
.settings-screen > .settings:has(.settings-panel:not([hidden]) .pp-page) {
  padding-inline: max(0px, 50% - 724px);
}

.pp-page {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding-bottom: 48px;
}

.pp-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  min-width: 0;
}
.pp-stat {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--v2-background-bg-layer-01);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
  animation: pp-stat-in 220ms ease-out both;
}
.pp-stat:nth-child(2) {
  animation-delay: 30ms;
}
.pp-stat:nth-child(3) {
  animation-delay: 60ms;
}
.pp-stat:nth-child(4) {
  animation-delay: 90ms;
}
.pp-stat-label {
  overflow: hidden;
  color: var(--v2-text-text-muted);
  font-size: 11px;
  font-weight: 530;
  letter-spacing: 0.03em;
  line-height: 1;
  text-overflow: ellipsis;
  text-transform: uppercase;
  white-space: nowrap;
}
.pp-stat-value {
  overflow: hidden;
  color: var(--v2-text-text-base);
  font-size: clamp(22px, 2.2vw, 32px);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-celebrate {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
  color: var(--v2-state-fg-success);
  font-size: 11px;
  font-weight: 530;
  line-height: 1;
  animation: pp-celebrate-in 220ms ease-out both;
}

.pp-filters {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.pp-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.pp-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--v2-text-text-muted);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}
.pp-chip:hover {
  background: var(--v2-overlay-simple-overlay-hover);
  color: var(--v2-text-text-base);
}
.pp-chip[aria-pressed="true"] {
  background: var(--v2-background-bg-layer-02);
  color: var(--v2-text-text-base);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-strong);
}
.pp-chip:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.pp-chip-count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--v2-background-bg-layer-02);
  color: var(--v2-text-text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  text-align: center;
}
.pp-chip[aria-pressed="true"] .pp-chip-count {
  background: var(--v2-background-bg-base);
  color: var(--v2-text-text-base);
}
.pp-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.pp-search {
  width: min(360px, 100%);
}

.pp-group {
  min-width: 0;
  margin-top: 4px;
}
.pp-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin: 0 0 8px;
  padding: 2px 0 0;
  border: 0;
  background: transparent;
  color: var(--v2-text-text-muted);
  font: inherit;
  font-size: 11px;
  font-weight: 530;
  letter-spacing: 0.03em;
  line-height: 18px;
  text-align: left;
  text-transform: uppercase;
  cursor: pointer;
}
.pp-group-head:hover {
  color: var(--v2-text-text-base);
}
.pp-group-head:focus-visible {
  border-radius: 4px;
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.pp-group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-group-count {
  flex-shrink: 0;
  color: var(--v2-text-text-faint);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 530;
  line-height: 1;
}

.pp-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.pp-card-slot {
  display: grid;
  grid-template-rows: 1fr;
  min-width: 0;
}
.pp-card {
  min-width: 0;
  overflow: hidden;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--v2-background-bg-layer-01);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
  transition: transform 120ms ease, box-shadow 120ms ease;
}
.pp-card--enter {
  animation: pp-card-in 180ms ease-out both;
  animation-delay: var(--pp-delay, 0ms);
}
.pp-card:hover {
  transform: translateY(-1px);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-strong), 0 4px 14px rgba(0, 0, 0, 0.06);
}
.pp-card[data-selected="true"] {
  box-shadow: inset 0 0 0 1px var(--v2-border-border-focus);
}
.pp-card[data-archived="true"] {
  opacity: 0.78;
}
.pp-card[data-expanded="true"] {
  box-shadow: inset 0 0 0 1px var(--v2-border-border-strong);
}
.pp-card:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 2px;
}
.pp-card-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 12px;
  min-width: 0;
}
.pp-card-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.pp-card-select {
  flex-shrink: 0;
  padding-top: 1px;
}
.pp-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}
.pp-chevron {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  margin-left: auto;
  color: var(--v2-text-text-muted);
  transition: transform 180ms ease-out;
}
.pp-chevron[data-open="true"] {
  transform: rotate(180deg);
}
.pp-name {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  color: var(--v2-text-text-base);
  font-size: 13px;
  font-weight: 530;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
}
.pp-badge {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--v2-background-bg-layer-02);
  color: var(--v2-text-text-muted);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.pp-badge[data-tone="warning"] {
  color: var(--v2-state-fg-warning);
}
.pp-badge[data-tone="danger"] {
  color: var(--v2-state-fg-danger);
}
.pp-badge[data-tone="info"] {
  color: var(--v2-text-text-base);
}
.pp-path {
  min-width: 0;
  overflow: hidden;
  color: var(--v2-text-text-muted);
  font-family: var(--font-family-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  min-width: 0;
  color: var(--v2-text-text-faint);
  font-size: 12px;
  line-height: 16px;
}
.pp-meta > span {
  white-space: nowrap;
}
.pp-meta-sep {
  color: var(--v2-text-text-faint);
}
.pp-stats {
  overflow: hidden;
  color: var(--v2-text-text-faint);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 0.5px solid var(--v2-border-border-muted);
}
.pp-card-actions > * {
  flex-shrink: 0;
}
.pp-card-actions [data-component="button-v2"] {
  white-space: nowrap;
}
.pp-group-select {
  width: 150px;
}
.pp-action-copied {
  color: var(--v2-state-fg-success);
}
.pp-talk {
  display: inline-flex;
  align-items: center;
}

.pp-expansion {
  display: grid;
  grid-template-rows: 0fr;
  min-width: 0;
  opacity: 0;
  transition: grid-template-rows 180ms ease-out, opacity 180ms ease-out;
}
.pp-expansion[data-open="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
}
.pp-expansion-inner {
  min-height: 0;
  overflow: hidden;
}
.pp-sessions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  margin-top: 12px;
  padding-top: 14px;
  border-top: 0.5px solid var(--v2-border-border-muted);
}
.pp-session-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 6px;
  color: var(--v2-text-text-faint);
  font-size: 12px;
  line-height: 16px;
}
.pp-session-summary > span {
  white-space: nowrap;
}
.pp-histogram {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  width: min(100%, 420px);
  height: 48px;
  padding-bottom: 2px;
  border-bottom: 0.5px solid var(--v2-border-border-muted);
}
.pp-histogram-bar {
  flex: 1;
  min-width: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--v2-background-bg-layer-03);
  transform-origin: bottom;
  animation: pp-bar-in 220ms ease-out both;
  animation-delay: var(--pp-bar-delay, 0ms);
}
.pp-histogram-bar[data-current="true"] {
  background: var(--v2-background-bg-accent);
}
.pp-session-search {
  width: min(360px, 100%);
}
.pp-session-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.pp-month {
  margin: 4px 0 0;
  color: var(--v2-text-text-muted);
  font-size: 11px;
  font-weight: 530;
  letter-spacing: 0.02em;
  line-height: 16px;
}
.pp-session-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.pp-session-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 0 4px;
  border-radius: 6px;
  animation: pp-row-in 160ms ease-out both;
  animation-delay: var(--pp-delay, 0ms);
}
.pp-session-row:hover {
  background: var(--v2-overlay-simple-overlay-hover);
}
.pp-session-open {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px 12px;
  min-width: 0;
  padding: 6px 4px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.pp-session-open:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}
.pp-session-title {
  min-width: 0;
  overflow: hidden;
  color: var(--v2-text-text-base);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-session-meta {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  color: var(--v2-text-text-faint);
  font-size: 11px;
  white-space: nowrap;
}
.pp-session-copy {
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 120ms ease;
}
.pp-session-row:hover .pp-session-copy,
.pp-session-row:focus-within .pp-session-copy {
  opacity: 1;
}
.pp-session-more {
  padding-top: 4px;
}
.pp-session-note {
  margin: 0;
  color: var(--v2-text-text-faint);
  font-size: 12px;
  line-height: 16px;
}
.pp-session-empty {
  padding: 12px 0 4px;
  color: var(--v2-text-text-muted);
  font-size: 13px;
}

.pp-bulk {
  position: sticky;
  top: 8px;
  z-index: 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--v2-background-bg-layer-02);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted), 0 2px 10px rgba(0, 0, 0, 0.05);
}
.pp-bulk-count {
  margin-right: 4px;
  color: var(--v2-text-text-base);
  font-size: 12px;
  font-weight: 530;
  white-space: nowrap;
}
.pp-bulk-select {
  width: 160px;
}
.pp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 48px 24px;
  border-radius: 12px;
  background: var(--v2-background-bg-layer-01);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
  color: var(--v2-text-text-muted);
  font-size: 13px;
  text-align: center;
}
.pp-empty > span {
  max-width: 420px;
}
.pp-empty [data-component="icon"] {
  color: var(--v2-text-text-faint);
}

.pp-inline {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pp-input {
  width: 200px;
}
.pp-error {
  margin-top: 4px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--v2-background-bg-layer-01);
  box-shadow: inset 0 0 0 0.5px var(--v2-border-border-muted);
  color: var(--v2-state-fg-danger);
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.pp-loading {
  display: flex;
  justify-content: center;
  padding: 32px 0;
}
.pp-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 4px;
}
.pp-swatch {
  position: relative;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px var(--v2-border-border-muted);
}
.pp-swatch[aria-pressed="true"] {
  box-shadow: 0 0 0 2px var(--v2-background-bg-layer-01), 0 0 0 4px var(--v2-border-border-inverse);
}
.pp-swatch:focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 3px;
}
.pp-check {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 10px;
  color: var(--v2-text-text-muted);
  font-size: 13px;
  line-height: 1.4;
}
.pp-check[data-tone="error"] {
  color: var(--v2-state-fg-danger);
}
.pp-check[data-tone="warning"] {
  color: var(--v2-state-fg-warning);
}
.pp-check[data-tone="ok"] {
  color: var(--v2-text-text-base);
}
.pp-code {
  font-family: var(--font-family-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.pp-merge-counts {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 16px;
  padding-top: 8px;
  color: var(--v2-text-text-muted);
  font-size: 13px;
}
.pp-merge-counts b {
  color: var(--v2-text-text-base);
  font-weight: 530;
  text-align: right;
}
.pp-dialog-field {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

@keyframes pp-card-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@keyframes pp-stat-in {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@keyframes pp-celebrate-in {
  from {
    opacity: 0;
    transform: translateY(2px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@keyframes pp-bar-in {
  from {
    opacity: 0.35;
    transform: scaleY(0);
  }
  to {
    opacity: 1;
    transform: scaleY(1);
  }
}
@keyframes pp-row-in {
  from {
    opacity: 0;
    transform: translateY(2px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 900px) {
  .pp-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 720px) {
  .pp-card-main {
    grid-template-columns: minmax(0, 1fr);
  }
  .pp-card-select {
    justify-self: start;
  }
  .pp-card-actions {
    justify-content: flex-start;
  }
  .pp-toolbar {
    align-items: stretch;
    flex-direction: column;
  }
  .pp-search {
    width: 100%;
  }
}
@media (max-width: 560px) {
  .pp-summary {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (hover: none) {
  .pp-session-copy {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pp-card,
  .pp-card--enter,
  .pp-card-slot,
  .pp-stat,
  .pp-celebrate,
  .pp-chip,
  .pp-histogram-bar,
  .pp-session-row {
    animation: none !important;
    transition: none !important;
  }
  .pp-expansion,
  .pp-chevron,
  .pp-session-copy {
    transition: none !important;
  }
  .pp-card:hover {
    transform: none;
  }
}
`
