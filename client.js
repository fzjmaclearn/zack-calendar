/**
 * Client half of the DSH calendar bundle.
 *
 * Registers a main panel under the `calendar` key and the matching
 * `sidebar.panellist` icon, so the calendar is a first-class destination in the
 * left rail rather than an overlay.
 *
 * Layout follows one rule: the left side is the day (time blocks, one primary
 * action per row), the right side is the person (today's movement prescription
 * and a one-line capture box). Everything secondary — backlog, fixed anchors,
 * the agent prompt — lives behind one menu, because seven groups in a 280px rail
 * was the part that felt like work.
 *
 * Every change goes through the package's own `/api/dsh-calendar` route, so the
 * panel and the agent tools share one implementation and one durable document.
 */

window.__ModuleLoader__.load({
  id: 'dsh-zack-todocalendar',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const API = '/api/dsh-calendar'
    const PERIODS = [
      ['morning', '上午'],
      ['afternoon', '下午'],
      ['evening', '晚上'],
    ]
    const SLOTS = [0, 1]
    const KINDS = [
      ['deep', '深度', '#4f7cff'],
      ['learn', '学习', '#12a594'],
      ['review', '复习', '#f5a524'],
      ['relax', '放松', '#b98cf0'],
      ['body', '运动', '#22c55e'],
      ['admin', '杂务', '#94a3b8'],
    ]
    const KIND_MAP = new Map(KINDS.map(([id, label, color]) => [id, { label, color }]))
    const PERIOD_LABEL = new Map(PERIODS)
    const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
    /** Mirrors the Host's idea cap, so the panel can warn before it bites. */
    const IDEA_CAP = 80
    /** Mirrors the Host defaults; the live state carries the authoritative copy. */
    const WINDOWS = {
      'morning:0': ['09:00', '10:30'],
      'morning:1': ['10:50', '12:00'],
      'afternoon:0': ['14:00', '15:30'],
      'afternoon:1': ['15:50', '17:00'],
      'evening:0': ['19:30', '20:45'],
      'evening:1': ['21:00', '22:00'],
    }

    /** Sidebar timer stylesheet; the panel sheet only exists while the panel is mounted. */
    const SIDEBAR_CSS = `
/* sidebar focus timer -- lives in the left rail so it stays visible while the
   user works anywhere else in the app. The big number counts DOWN so the
   endpoint stays visible (goal-gradient); the bar and the small line keep the
   sense of time already invested. Sized for a ~264-420px rail. */
.dcal-side{display:flex;flex-direction:column;gap:5px;padding:10px 11px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);
  font-size:12px;line-height:1.45;color:var(--dsw-alias-label-primary);min-width:0}
.dcal-sidehead{display:flex;align-items:center;gap:6px;font-size:10px;letter-spacing:.04em;
  color:var(--dsw-alias-label-secondary);min-height:18px;min-width:0}
.dcal-sidehead b{font-weight:600;font-size:10px;color:var(--dsw-alias-label-primary);letter-spacing:.04em;flex:none}
.dcal-sidelabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dcal-sidecap{flex:none;font-size:9px;line-height:14px;padding:0 4px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dcal-sideicon{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;
  font-size:12px;line-height:1;padding:2px 4px;border-radius:4px}
.dcal-sideicon:hover{background:var(--dcal-hover,color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent));
  color:var(--dsw-alias-label-primary)}
.dcal-sidetime{font-size:30px;line-height:1.05;font-weight:600;letter-spacing:-.02em;
  font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
.dcal-sidetime[data-state="ending"]{color:var(--dsw-alias-state-warn-primary)}
.dcal-sidetime[data-state="over"]{color:var(--dsw-alias-state-error-primary)}
.dcal-sidetime[data-state="done"]{color:var(--dsw-alias-state-success-primary)}
.dcal-sidetime[data-state="idle"]{font-size:22px;color:var(--dsw-alias-label-secondary)}
.dcal-sidetimecap{font-size:10px;font-weight:600;letter-spacing:.03em;color:var(--dsw-alias-label-secondary)}
.dcal-sidetitle{font-size:12px;font-weight:600;line-height:1.35;word-break:break-word;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dcal-sidegoal{display:flex;align-items:center;gap:4px;font-size:10.5px;color:var(--dsw-alias-label-secondary);
  min-width:0;overflow:hidden}
.dcal-sidegoal em{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dcal-sidegoal i{flex:none}
.dcal-sidebar2{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-top:1px}
.dcal-sidebar2 i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);
  transition:width .4s linear}
.dcal-sidemeta{font-size:10px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dcal-sideactions{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:1px}
.dcal-sidebtn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font-size:11px;padding:3px 8px;border-radius:6px;cursor:pointer;
  min-height:24px;white-space:nowrap}
.dcal-sidebtn:hover{background:var(--dcal-hover,color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent))}
.dcal-sidebtn[data-primary="true"]{background:var(--dsw-alias-brand-primary);
  border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.dcal-sidebtn[data-quiet="true"]{border-color:transparent;background:transparent;
  color:var(--dsw-alias-label-secondary)}
.dcal-sidebtn[data-quiet="true"]:hover{color:var(--dsw-alias-label-primary)}
.dcal-sidehint{font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-secondary)}

/* Collapsed rail (~36px): only the number fits. */
.dcal-sidenarrow{display:flex;flex-direction:column;align-items:center;justify-content:center;
  width:100%;padding:4px 0;border-radius:7px;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);line-height:1.1}
.dcal-sidenarrowtime{font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;
  color:var(--dsw-alias-label-primary)}
.dcal-sidenarrowunit{font-size:8px;color:var(--dsw-alias-label-secondary)}
@media (prefers-reduced-motion:reduce){.dcal-sidebar2 i{transition:none}}
`

    const CSS = `
.dcal-page{--dcal-hover:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45}
.dcal-head{display:flex;align-items:center;gap:10px;
  padding:calc(10px + var(--dsh-frame-top-clearance, 0px)) 18px 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1);flex:none;min-height:48px}
.dcal-title{font-size:14px;font-weight:600;letter-spacing:.01em}
.dcal-tabs{display:flex;gap:1px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1)}
.dcal-tab{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;
  padding:4px 12px;border-radius:6px;cursor:pointer;min-height:24px}
.dcal-tab:hover{color:var(--dsw-alias-label-primary)}
.dcal-tab[data-active="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}
.dcal-nav{display:flex;align-items:center;gap:2px;margin-left:4px}
.dcal-iconbtn{border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);
  min-width:26px;height:26px;border-radius:6px;cursor:pointer;line-height:1;font-size:13px;padding:0 6px}
.dcal-iconbtn:hover{background:var(--dcal-hover);color:var(--dsw-alias-label-primary)}
.dcal-iconbtn:focus-visible,.dcal-btn:focus-visible,.dcal-tab:focus-visible,.dcal-empty:focus-visible,
.dcal-block:focus-visible,.dcal-noteitem:focus-visible,.dcal-slotbtn:focus-visible,.dcal-kindbtn:focus-visible,
.dcal-recorddel:focus-visible,.dcal-note2body:focus-visible,.dcal-note2empty:focus-visible,
.dcal-ideabody:focus-visible,.dcal-ideasmore:focus-visible,.dcal-ideacheck:focus-visible,
.dcal-recordeditbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dcal-date{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}
.dcal-spacer{flex:1}
.dcal-ghost{border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);
  font-size:12px;padding:4px 10px;border-radius:6px;cursor:pointer;white-space:nowrap;min-height:26px}
.dcal-ghost:hover{background:var(--dcal-hover);color:var(--dsw-alias-label-primary)}
.dcal-body{display:flex;flex:1;min-height:0}
.dcal-main{flex:1;min-width:0;overflow:auto;padding:14px 18px 22px}
.dcal-rail{width:300px;flex:none;border-left:1px solid var(--dsw-alias-border-l1);overflow:auto;
  padding:14px;display:flex;flex-direction:column;gap:14px;background:var(--dsw-alias-bg-base)}
.dcal-notice{display:flex;align-items:center;gap:10px;border:1px solid var(--dsw-alias-state-success-primary);
  color:var(--dsw-alias-state-success-primary);border-radius:7px;padding:6px 10px;font-size:11.5px;margin-bottom:10px;
  position:sticky;top:0;z-index:3;background:var(--dsw-alias-bg-base)}
.dcal-notice span{flex:1}
.dcal-error{border:1px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);
  border-radius:7px;padding:6px 10px;font-size:11.5px;white-space:pre-wrap;margin-bottom:10px}
.dcal-hint{font-size:11px;line-height:1.6;color:var(--dsw-alias-label-secondary)}

/* day timeline */
.dcal-period{margin-bottom:12px}
.dcal-periodhead{display:flex;align-items:baseline;gap:8px;padding-bottom:4px;margin-bottom:2px;
  border-bottom:1px solid var(--dsw-alias-border-l1)}
.dcal-periodlabel{font-size:12px;font-weight:600;letter-spacing:.02em}
.dcal-periodmeta{font-size:10.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dcal-row{display:grid;grid-template-columns:58px minmax(0,1fr);gap:10px;align-items:start;
  padding:4px 2px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dcal-row:last-child{border-bottom:0}
.dcal-row[data-over="true"]{background:var(--dcal-hover);border-radius:7px}
.dcal-time{display:flex;flex-direction:column;padding-top:9px;font-variant-numeric:tabular-nums}
.dcal-time b{font-size:11.5px;font-weight:600}
.dcal-time span{font-size:10px;color:var(--dsw-alias-label-secondary)}
.dcal-zone{min-width:0;display:flex;flex-direction:column;gap:4px}
.dcal-empty{min-height:44px;display:flex;align-items:center;gap:8px;padding:0 10px;border-radius:7px;
  border:1px dashed var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);
  font-size:12px;cursor:pointer;text-align:left;width:100%}
.dcal-empty:hover{border-color:var(--dsw-alias-border-l2);background:var(--dcal-hover);
  color:var(--dsw-alias-label-primary)}
.dcal-empty i{font-style:normal;font-size:13px;line-height:1}
.dcal-empty em{font-style:normal;font-size:10.5px;opacity:.75;margin-left:auto;font-variant-numeric:tabular-nums}
.dcal-block{width:100%;display:flex;gap:9px;align-items:flex-start;padding:8px 10px;border-radius:7px;
  border:1px solid var(--dsw-alias-border-l1);border-left-width:3px;background:var(--dsw-alias-bg-layer-1);
  cursor:pointer;user-select:none;text-align:left;color:inherit;min-height:44px}
.dcal-block:hover{background:var(--dcal-hover)}
.dcal-block[data-open="true"]{border-color:var(--dsw-alias-brand-primary)}
.dcal-block[data-done="true"]{opacity:.5}
.dcal-blockmain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dcal-blocktitle{font-size:13px;line-height:1.35;word-break:break-word}
.dcal-block[data-done="true"] .dcal-blocktitle{text-decoration:line-through}
.dcal-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dcal-chip{border-radius:999px;padding:0 6px;line-height:15px;font-size:10px;border:1px solid var(--dsw-alias-border-l1);
  white-space:nowrap}
.dcal-dot{width:6px;height:6px;border-radius:999px;display:inline-block;flex:none}
.dcal-check{width:22px;height:22px;border-radius:999px;border:1.5px solid var(--dsw-alias-border-l2);background:transparent;
  cursor:pointer;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;color:transparent;padding:0}
.dcal-check:hover{border-color:var(--dsw-alias-brand-primary)}
.dcal-check[data-on="true"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}

/* inline editor and prompts -- disclosure instead of replacing the whole rail */
.dcal-editor{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);
  padding:9px 10px;display:flex;flex-direction:column;gap:7px}
.dcal-editorrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcal-field{display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dcal-input,.dcal-select{width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);border-radius:6px;color:var(--dsw-alias-label-primary);font-size:12px;
  padding:6px 8px;font-family:inherit;min-height:30px}
.dcal-input:focus-visible,.dcal-select:focus-visible{
  outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.dcal-inputtime{width:96px;flex:none}
.dcal-inputtitle{flex:1;min-width:120px}
.dcal-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcal-btn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font-size:11.5px;padding:5px 10px;border-radius:6px;cursor:pointer;
  white-space:nowrap;min-height:28px}
.dcal-btn:hover{background:var(--dcal-hover)}
.dcal-btn[data-primary="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-bg-base)}
.dcal-btn[data-quiet="true"]{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.dcal-btn[data-quiet="true"]:hover{color:var(--dsw-alias-label-primary);background:var(--dcal-hover)}
.dcal-btn[data-danger="true"]{color:var(--dsw-alias-state-error-primary);border-color:transparent;background:transparent}
.dcal-btn[data-danger="true"]:hover{background:var(--dcal-hover)}
.dcal-btn:disabled{opacity:.5;cursor:default}
.dcal-addrow{display:flex;align-items:flex-end;gap:6px;flex-wrap:wrap;width:100%;
  border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px;background:var(--dsw-alias-bg-layer-2)}
.dcal-prompt{border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-brand-primary);
  border-radius:7px;background:var(--dsw-alias-bg-layer-2);padding:8px 10px;display:flex;flex-direction:column;gap:6px}
.dcal-promptq{font-size:11.5px;color:var(--dsw-alias-label-secondary)}

/* a block's own log -- written inside the block, stamped, and kept */
.dcal-records{display:flex;flex-direction:column;gap:5px;border-top:1px dashed var(--dsw-alias-border-l1);padding-top:8px}
.dcal-recordshead{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dcal-recordshead b{font-weight:600;color:var(--dsw-alias-label-primary);font-size:11px}
.dcal-recordinput{display:flex;align-items:center;gap:6px}
.dcal-recordlist{display:flex;flex-direction:column;gap:1px;max-height:200px;overflow:auto}
.dcal-recorditem{display:flex;align-items:flex-start;gap:8px;padding:4px;border-radius:6px}
.dcal-recorditem:hover{background:var(--dcal-hover)}
.dcal-recordtime{flex:none;width:52px;font-size:10px;line-height:1.6;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;white-space:nowrap}
.dcal-recordtext{flex:1;min-width:0;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.dcal-recordactions{display:flex;align-items:center;gap:2px;flex:none}
.dcal-recordeditbtn,.dcal-recorddel{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;
  font-size:11px;line-height:1;padding:2px 4px;border-radius:4px;opacity:0}
.dcal-recorditem:hover .dcal-recordeditbtn,.dcal-recorditem:hover .dcal-recorddel,
.dcal-recordeditbtn:focus-visible,.dcal-recorddel:focus-visible{opacity:1}
/* Touch screens have no hover: keep the controls faintly visible there. */
@media (hover: none){.dcal-recordeditbtn,.dcal-recorddel{opacity:.55}}
.dcal-recordeditbtn:hover{color:var(--dsw-alias-brand-primary)}
.dcal-recorddel:hover{color:var(--dsw-alias-state-error-primary)}
.dcal-recordedit{align-items:center}
.dcal-recordnone{font-size:10.5px;color:var(--dsw-alias-label-secondary)}

/* reviews strip */
.dcal-reviews{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:7px 10px;margin-bottom:12px;
  background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px}
.dcal-reviewshead{display:flex;align-items:center;gap:8px;font-size:11.5px}
.dcal-reviewshead b{font-weight:600}
.dcal-reviewlist{display:flex;flex-direction:column;gap:4px}
.dcal-reviewitem{display:flex;align-items:center;gap:8px;font-size:12px;padding:2px 0}
.dcal-reviewitem span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* week grid */
.dcal-weekscroll{overflow-x:auto}
.dcal-week{display:flex;flex-direction:column;gap:4px;min-width:680px}
.dcal-weekhead{display:grid;grid-template-columns:56px repeat(7,minmax(0,1fr));gap:4px;align-items:end;
  padding-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dcal-weekday{text-align:center;font-size:11px;color:var(--dsw-alias-label-secondary);padding-bottom:2px}
.dcal-weekday b{display:block;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);
  margin-top:1px;font-variant-numeric:tabular-nums}
.dcal-weekday[data-today="true"] b{color:var(--dsw-alias-brand-primary)}
.dcal-weekday em{font-style:normal;font-size:9.5px;opacity:.8}
.dcal-weekgrid{display:grid;grid-template-columns:56px repeat(7,minmax(0,1fr));gap:4px}
.dcal-weekslotlabel{font-size:10px;color:var(--dsw-alias-label-secondary);text-align:right;padding:4px 4px 0 0;
  font-variant-numeric:tabular-nums}
.dcal-weekcell{min-height:52px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-1);
  padding:3px;display:flex;flex-direction:column;gap:2px;cursor:pointer;text-align:left;align-items:stretch}
.dcal-weekcell:hover{background:var(--dcal-hover)}
.dcal-weekcell[data-over="true"]{border-color:var(--dsw-alias-brand-primary)}
.dcal-weekcell[data-today="true"]{background:var(--dsw-alias-bg-layer-2)}
.dcal-weekcell[data-empty="true"]{border-style:dashed;color:var(--dsw-alias-label-secondary);
  align-items:center;justify-content:center;font-size:11px}
.dcal-weekitem{font-size:10.5px;line-height:1.3;padding:2px 4px;border-radius:3px;border-left:2px solid;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:var(--dsw-alias-bg-layer-2)}
.dcal-weekitem[data-done="true"]{opacity:.5;text-decoration:line-through}

/* month grid */
.dcal-monthhead{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;margin-bottom:4px;font-size:10.5px;
  color:var(--dsw-alias-label-secondary);text-align:center}
.dcal-month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
.dcal-mcell{min-height:72px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;padding:5px 6px;cursor:pointer;
  display:flex;flex-direction:column;gap:3px;background:var(--dsw-alias-bg-layer-1);text-align:left}
.dcal-mcell:hover{background:var(--dcal-hover)}
.dcal-mcell[data-outside="true"]{opacity:.4}
.dcal-mcell[data-today="true"]{border-color:var(--dsw-alias-brand-primary)}
.dcal-mtop{display:flex;align-items:baseline;justify-content:space-between;font-size:11.5px;font-variant-numeric:tabular-nums}
.dcal-mdots{display:flex;gap:2px;flex-wrap:wrap}
.dcal-mdots i{width:5px;height:5px;border-radius:999px;display:block}
.dcal-mmore{font-size:10px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* goals */
.dcal-goals{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;align-items:start}
.dcal-goalcard{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:12px 13px;display:flex;
  flex-direction:column;gap:9px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.dcal-goalhead{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;min-width:0}
.dcal-goalhead span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcal-goalstat{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums}
.dcal-goalstat b{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600}
.dcal-typebadge{font-size:9.5px;line-height:15px;padding:0 5px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-secondary);letter-spacing:.04em;flex:none;font-weight:500}
.dcal-typebadge[data-kind="work"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dcal-typebadge[data-kind="done"]{border-color:var(--dsw-alias-state-success-primary);
  color:var(--dsw-alias-state-success-primary)}
.dcal-rounds{display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:10.5px;
  color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dcal-round{width:15px;height:15px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);display:flex;
  align-items:center;justify-content:center;font-size:8.5px;font-style:normal;flex:none}
.dcal-round[data-state="closed"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);
  color:var(--dsw-alias-bg-base)}
.dcal-round[data-state="now"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600}
.dcal-goalactions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcal-heat{display:grid;grid-auto-flow:column;grid-template-rows:repeat(7,10px);gap:2px;overflow-x:auto;padding-bottom:2px}
.dcal-heat i{width:10px;height:10px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1);display:block;cursor:pointer}
.dcal-heat i:hover{border-color:var(--dsw-alias-brand-primary)}
.dcal-heatlegend{display:flex;align-items:center;gap:5px;font-size:10px;color:var(--dsw-alias-label-secondary)}
.dcal-heatlegend b{display:block;width:10px;height:10px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1)}
.dcal-recent{display:flex;flex-wrap:wrap;gap:4px}
.dcal-recent span{font-size:10px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);
  border-radius:999px;padding:0 6px;line-height:16px}
.dcal-goalempty{font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dcal-kinds{display:flex;gap:5px;flex-wrap:wrap}
.dcal-kindbtn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-secondary);font-size:11px;padding:3px 9px;border-radius:999px;cursor:pointer;min-height:26px}
.dcal-kindbtn[data-on="true"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600}
.dcal-goalform{display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;
  padding:8px;background:var(--dsw-alias-bg-layer-1)}
.dcal-scheduler{display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-border-l2);
  border-radius:8px;padding:8px;background:var(--dsw-alias-bg-layer-2)}
.dcal-schedulerhead{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;min-width:0}
.dcal-schedulerhead span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcal-schedulerrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcal-slotbtn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font-size:11px;padding:4px 9px;border-radius:999px;cursor:pointer;
  min-height:26px;font-variant-numeric:tabular-nums}
.dcal-slotbtn:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dcal-slotbtn:disabled{opacity:.5;cursor:default}

/* movement bar -- a summary at the bottom-left of the day, not a card in the rail */
.dcal-card{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);
  padding:12px;display:flex;flex-direction:column;gap:9px}
.dcal-cardhead{display:flex;align-items:baseline;gap:6px;font-size:11.5px;font-weight:600;letter-spacing:.02em}
.dcal-cardhead span{font-weight:400;color:var(--dsw-alias-label-secondary);font-size:10.5px;margin-left:auto;
  font-variant-numeric:tabular-nums}
.dcal-movebarwrap{max-width:620px;margin-top:14px}
.dcal-movebar{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);
  padding:8px 10px;display:flex;flex-direction:column;gap:5px}
.dcal-movebarrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;min-height:26px}
.dcal-movebarlabel{font-size:10.5px;font-weight:600;letter-spacing:.03em;color:var(--dsw-alias-label-secondary)}
.dcal-movebarrow b{font-weight:600}
.dcal-movebarmeta{font-size:10.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dcal-movebardetail{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l1);
  padding-top:8px;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.dcal-movewhy{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-primary);opacity:.85}
.dcal-movecircuit{font-size:11px;font-weight:600;color:var(--dsw-alias-brand-primary);letter-spacing:.02em}
.dcal-movesteps{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:7px}
.dcal-movestep{color:var(--dsw-alias-label-primary)}
.dcal-movestep::marker{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dcal-movestephead{display:flex;align-items:baseline;gap:8px;justify-content:space-between;flex-wrap:wrap}
.dcal-movestephead b{font-weight:600;font-size:11.5px}
.dcal-movehint{font-size:10.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dcal-movecue{font-size:10.5px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.dcal-doneflag{font-size:11px;color:var(--dsw-alias-state-success-primary);display:flex;align-items:center;gap:5px}
.dcal-aimedit{display:flex;align-items:center;gap:6px}

/* notes -- capture first, filing second */
.dcal-notes{display:flex;flex-direction:column;gap:8px}
.dcal-noteinput{display:flex;flex-direction:column;gap:6px}
.dcal-notelist{display:flex;flex-direction:column;gap:10px;max-height:420px;overflow:auto}
.dcal-notegroup{display:flex;flex-direction:column;gap:2px}
.dcal-notegrouptitle{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--dsw-alias-label-secondary);
  letter-spacing:.04em;padding:2px 2px 3px;border-bottom:1px solid var(--dsw-alias-border-l1);margin-bottom:2px}
.dcal-notegrouptitle b{font-weight:600;color:var(--dsw-alias-label-primary);font-size:10.5px}
.dcal-notegrouptitle span{font-variant-numeric:tabular-nums}
.dcal-noteitem{display:flex;gap:6px;align-items:flex-start;padding:6px 4px;border-radius:6px;text-align:left;
  background:transparent;border:1px solid transparent;color:inherit;width:100%;flex-wrap:wrap}
.dcal-noteitem:hover{background:var(--dcal-hover)}
.dcal-notemeta{flex:none;width:34px;font-size:10px;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;padding-top:2px}
.dcal-notetext{flex:1;min-width:0;font-size:12px;line-height:1.5;word-break:break-word;white-space:pre-wrap}
.dcal-noteactions{display:flex;align-items:center;gap:2px;flex:none}
.dcal-topicbtn{flex:none;border:1px solid var(--dsw-alias-border-l1);background:transparent;
  color:var(--dsw-alias-label-secondary);font-size:9.5px;padding:0 6px;border-radius:999px;cursor:pointer;
  line-height:16px;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcal-topicbtn:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.dcal-topicbtn[data-filed="true"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dcal-topicmenu{flex-basis:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;
  background:var(--dsw-alias-bg-layer-2);padding:6px;display:flex;flex-direction:column;gap:3px;margin-top:2px}
.dcal-topicopt{border:0;background:transparent;color:var(--dsw-alias-label-primary);font-size:11.5px;text-align:left;
  padding:4px 6px;border-radius:5px;cursor:pointer;display:flex;align-items:center;gap:6px}
.dcal-topicopt:hover{background:var(--dcal-hover)}
.dcal-topicopt[data-on="true"]{color:var(--dsw-alias-brand-primary);font-weight:600}
.dcal-topicopt em{font-style:normal;font-size:9.5px;color:var(--dsw-alias-label-secondary);margin-left:auto}
.dcal-topicnew{display:flex;gap:5px;align-items:center;border-top:1px solid var(--dsw-alias-border-l1);padding-top:5px;margin-top:2px}
.dcal-notedel{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;
  font-size:12px;padding:0 2px;opacity:0;width:16px}
.dcal-noteitem:hover .dcal-notedel,.dcal-notedel:focus-visible{opacity:1}
.dcal-notedel:hover{color:var(--dsw-alias-state-error-primary)}

/* goal notebook -- one page per goal: where it stands, what is stuck, the ideas
   that have not been used up yet, and the timeline of how it got here. */
.dcal-goalpage{display:flex;flex-direction:column;gap:15px}
/* The goal page can be opened while 更多 is still up, so it stacks above it. */
.dcal-goalmask{z-index:42}
/* Wider than the plain drawer: the notebook shows two snapshots side by side and
   renders markdown, which reads badly in a 340px column. */
.dcal-goaldrawer{width:min(560px, 94vw);z-index:43}
/* Feedback for the goal page lives INSIDE the drawer: the page-level notice sits
   under the mask, so a save that failed there would look like nothing happened. */
/* Sticky: the drawer scrolls, so a confirmation raised by an action at the
   bottom of the timeline would otherwise appear above the fold. */
.dcal-goalstatus{position:sticky;top:-16px;z-index:2;display:flex;align-items:center;gap:8px;border-radius:7px;
  padding:6px 9px;font-size:11.5px;border:1px solid var(--dsw-alias-state-success-primary);
  color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-bg-overlay);
  box-shadow:0 2px 8px rgba(0,0,0,.08)}
.dcal-goalstatus[data-error="true"]{border-color:var(--dsw-alias-state-error-primary);
  color:var(--dsw-alias-state-error-primary)}
.dcal-goalstatus span{flex:1;min-width:0;word-break:break-word}

/* A section of the notebook: one heading, one promise about what it holds. The
   heading is what keeps 进度 / 卡点 / 点子 / 时间线 from being one soup. */
.dcal-sec{display:flex;flex-direction:column;gap:8px;min-width:0}
.dcal-sechead{display:flex;align-items:center;gap:8px;padding-bottom:5px;
  border-bottom:1px solid var(--dsw-alias-border-l1);font-size:10.5px;color:var(--dsw-alias-label-secondary);
  letter-spacing:.03em;flex-wrap:wrap}
.dcal-sechead b{font-weight:600;font-size:11.5px;color:var(--dsw-alias-label-primary);letter-spacing:.02em}
.dcal-sechead span{font-variant-numeric:tabular-nums}
.dcal-sechead em{font-style:normal;font-size:10px;color:var(--dsw-alias-label-secondary);opacity:.85}

/* Two snapshots side by side: they are both "now", so they share a row and the
   page does not spend its first screen on two tall boxes. */
.dcal-snaps{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;align-items:start}
.dcal-note2{display:flex;flex-direction:column;gap:5px;min-width:0;padding:8px 10px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dcal-note2[data-tone="blocker"]{border-color:var(--dsw-alias-border-l1)}
.dcal-note2[data-tone="blocker"][data-blocked="true"]{border-color:var(--dsw-alias-state-warn-primary)}
.dcal-note2head{display:flex;align-items:center;gap:6px;font-size:10.5px;letter-spacing:.03em;
  color:var(--dsw-alias-label-secondary);min-width:0}
.dcal-note2head b{font-weight:600;font-size:11.5px;color:var(--dsw-alias-label-primary);letter-spacing:.02em;flex:none}
.dcal-note2head span{font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcal-note2head i{font-style:normal;font-weight:600;color:var(--dsw-alias-state-warn-primary);font-size:10.5px}
.dcal-note2body{border-radius:6px;cursor:text;min-width:0}
.dcal-note2body:hover{background:var(--dcal-hover)}
.dcal-note2empty{padding:3px 2px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);cursor:text}
.dcal-note2empty:hover{color:var(--dsw-alias-label-primary)}.dcal-note2edit{display:flex;flex-direction:column;gap:6px}
.dcal-notearea{width:100%;box-sizing:border-box;min-height:92px;resize:vertical;display:block;
  background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;
  color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.6;padding:7px 9px;font-family:inherit}
.dcal-notearea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.dcal-notearea[data-compact="true"]{min-height:52px}

/* ideas: a shelf you rearrange, not a log you read top to bottom */
.dcal-ideas{display:flex;flex-direction:column;gap:5px;max-height:330px;overflow:auto;padding-right:2px}
.dcal-idea{display:flex;align-items:flex-start;gap:8px;padding:7px 9px;border-radius:8px;min-width:0;
  border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dcal-idea:hover{background:var(--dcal-hover)}
.dcal-idea[data-over="true"]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary)}
.dcal-idea[data-done="true"]{border-style:dashed}
.dcal-idea[data-done="true"] .dcal-ideabody{color:var(--dsw-alias-label-secondary)}
/* The grip is the ONLY draggable part: making the whole row draggable would
   turn "select some text" into "reorder the shelf". */
.dcal-ideagrip{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:grab;
  font-size:11px;line-height:1;padding:3px 1px;margin-top:2px;letter-spacing:-1px;opacity:.55;
  width:12px;min-height:24px;display:flex;align-items:center;justify-content:center}
.dcal-ideagrip:hover{opacity:1;color:var(--dsw-alias-label-primary)}
.dcal-idea[data-done="true"] .dcal-ideagrip{visibility:hidden}
.dcal-ideabody{flex:1;min-width:0;font-size:12.5px;line-height:1.6;cursor:text;border-radius:5px}
.dcal-ideabody:hover{background:var(--dcal-hover)}
.dcal-ideacheck{flex:none;width:26px;height:26px;border-radius:999px;border:1.5px solid var(--dsw-alias-border-l2);
  background:transparent;color:transparent;font-size:11px;line-height:1;padding:0;cursor:pointer;margin-top:-1px;
  display:flex;align-items:center;justify-content:center}
.dcal-ideacheck:hover{border-color:var(--dsw-alias-state-success-primary)}
.dcal-ideacheck[data-on="true"]{border-color:var(--dsw-alias-state-success-primary);
  color:var(--dsw-alias-state-success-primary)}
.dcal-ideaops{display:flex;align-items:center;gap:2px;flex:none;margin-left:auto;margin-top:3px}
.dcal-ideatime{font-size:10.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;
  white-space:nowrap;padding-right:2px}
/* The delete/move controls belong to the idea row, not to a block record, so they
   need their own always-visible treatment: a hover-only × would be unfindable on
   a shelf where every row is the same shape. */
.dcal-ideaops .dcal-recorddel,.dcal-ideaops .dcal-ideamove{opacity:.6;width:22px;min-height:22px;font-size:12px}
.dcal-ideaops .dcal-recorddel:hover{opacity:1}
.dcal-ideamove{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;
  line-height:1;padding:2px 1px;border-radius:4px;font-size:10px}
.dcal-ideamove:hover:not(:disabled){color:var(--dsw-alias-brand-primary);opacity:1}
.dcal-ideamove:disabled{opacity:.22;cursor:default}
.dcal-ideaedit{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.dcal-ideaused{display:flex;flex-direction:column;gap:5px}
.dcal-ideasmore{align-self:flex-start;border:0;background:transparent;color:var(--dsw-alias-label-secondary);
  font-size:10.5px;padding:2px 0;cursor:pointer;min-height:24px;letter-spacing:.02em}
.dcal-ideasmore:hover{color:var(--dsw-alias-label-primary)}
.dcal-ideaempty{font-size:10.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);
  border:1px dashed var(--dsw-alias-border-l1);border-radius:7px;padding:9px 10px}

/* markdown, rendered for reading only -- the stored text is never rewritten */
.dcal-md{font-size:12.5px;line-height:1.62;min-width:0;word-break:break-word}
.dcal-md > :first-child{margin-top:0}
.dcal-md > :last-child{margin-bottom:0}
.dcal-mdp{margin:0;white-space:pre-wrap}
.dcal-mdh{margin:6px 0 3px;font-weight:600;line-height:1.4;font-size:13px}
.dcal-mdh[data-level="1"]{font-size:15px}
.dcal-mdh[data-level="2"]{font-size:14px}
.dcal-mdh[data-level="3"],.dcal-mdh[data-level="4"],
.dcal-mdh[data-level="5"],.dcal-mdh[data-level="6"]{font-size:12.5px;color:var(--dsw-alias-label-primary)}
.dcal-mdlist{margin:3px 0;padding-left:19px;display:flex;flex-direction:column;gap:2px}
.dcal-mdlist li{white-space:pre-wrap}
.dcal-mdlist li::marker{color:var(--dsw-alias-label-secondary)}
.dcal-mdquote{margin:4px 0;padding:2px 0 2px 9px;border-left:2px solid var(--dsw-alias-border-l2);
  color:var(--dsw-alias-label-secondary)}
.dcal-mdpre{margin:4px 0;padding:7px 9px;border-radius:6px;overflow:auto;
  background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);font-size:11.5px;
  line-height:1.5;white-space:pre}
.dcal-mdcode{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1);font-size:11.5px}
.dcal-mdhr{border:0;border-top:1px solid var(--dsw-alias-border-l1);margin:7px 0}
.dcal-mdlink{color:var(--dsw-alias-brand-primary);text-decoration:none;border-bottom:1px solid currentColor}
.dcal-mdlink:hover{opacity:.85}

/* timeline -- same shape as before, now readable as markdown */
.dcal-tl{display:flex;flex-direction:column;gap:1px;max-height:260px;overflow:auto}
.dcal-tlitem{display:flex;align-items:flex-start;gap:8px;padding:5px 4px;border-radius:6px}
.dcal-tlitem:hover{background:var(--dcal-hover)}
/* The timeline's edit/delete buttons reuse the block-record classes, which hide
   until their own row is hovered. The timeline row has a different class, so it
   needs its own rule or the only edit/delete affordance here would be invisible. */
.dcal-tlitem:hover .dcal-recordeditbtn,.dcal-tlitem:hover .dcal-recorddel,
.dcal-tlitem .dcal-recordeditbtn:focus-visible,.dcal-tlitem .dcal-recorddel:focus-visible{opacity:1}
.dcal-tltime{flex:none;width:52px;font-size:10px;line-height:1.6;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;white-space:nowrap}
.dcal-tlkind{flex:none;font-size:9.5px;line-height:15px;padding:0 5px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-secondary);letter-spacing:.03em}
.dcal-tlkind[data-kind="blocker"]{border-color:var(--dsw-alias-state-warn-primary);
  color:var(--dsw-alias-state-warn-primary)}
.dcal-tlkind[data-kind="note"]{border-color:var(--dsw-alias-border-l2)}
.dcal-tltext{flex:1;min-width:0;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.dcal-tlactions{display:flex;align-items:center;gap:2px;flex:none}
/* the goal card shows one line of the page, so the drawer is never required */
.dcal-goalpeek{display:flex;flex-direction:column;gap:2px;font-size:10.5px;line-height:1.5;
  color:var(--dsw-alias-label-secondary);min-width:0}
.dcal-goalpeek b{font-weight:600;color:var(--dsw-alias-label-primary);font-size:10.5px;letter-spacing:.03em}
.dcal-goalpeek i{font-style:normal;color:var(--dsw-alias-state-warn-primary);font-weight:600}
.dcal-goalpeek span{overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;
  -webkit-box-orient:vertical;word-break:break-word}

/* goal boxes -- a collapsible shelf over the same cards, not a second card type */
.dcal-boxes{display:flex;flex-direction:column;gap:8px}
.dcal-box{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);
  display:flex;flex-direction:column;min-width:0}
.dcal-box[data-open="true"]{border-color:var(--dsw-alias-border-l2)}
.dcal-box[data-over="true"]{border-color:var(--dsw-alias-brand-primary)}
.dcal-box[data-dragging="true"]{opacity:.55}
.dcal-boxhead{display:flex;align-items:center;gap:8px;padding:8px 10px;min-height:42px;cursor:pointer;
  border-radius:9px;text-align:left;background:transparent;border:0;color:inherit;width:100%;flex-wrap:wrap}
.dcal-boxhead:hover{background:var(--dcal-hover)}
.dcal-boxhead:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dcal-boxchev{flex:none;font-size:9px;line-height:1;color:var(--dsw-alias-label-secondary);width:10px;
  transition:transform .12s ease}
.dcal-box[data-open="true"] .dcal-boxchev{transform:rotate(90deg)}
.dcal-boxicon{flex:none;font-size:13px;line-height:1}
.dcal-boxname{font-size:12.5px;font-weight:600;max-width:220px;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap}
.dcal-boxcount{flex:none;font-size:10px;line-height:15px;padding:0 6px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums}
.dcal-boxpin{flex:none;font-size:9.5px;line-height:15px;padding:0 5px;border-radius:999px;
  border:1px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.dcal-boxsum{display:flex;align-items:center;gap:9px;font-size:10.5px;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;min-width:0;flex-wrap:wrap}
.dcal-boxsum b{font-weight:600;color:var(--dsw-alias-label-primary);font-size:11px}
/* the merged mini heat: one column per day, height by that day's busiest goal */
.dcal-boxheat{display:flex;align-items:flex-end;gap:1px;height:14px;flex:none}
.dcal-boxheat i{width:3px;border-radius:1px;background:var(--dsw-alias-bg-layer-2);display:block;
  min-height:3px;border:1px solid var(--dsw-alias-border-l1);border-bottom:0}
.dcal-boxops{display:flex;align-items:center;gap:2px;flex:none;margin-left:auto}
.dcal-boxbody{border-top:1px solid var(--dsw-alias-border-l1);padding:10px}
/* Inside a box the padding and the border already eat the width, so the nested
   grid gets a smaller minimum: a 300px card floor would overflow the panel. */
.dcal-boxbody .dcal-goals{grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}
.dcal-boxempty{font-size:10.5px;color:var(--dsw-alias-label-secondary);border:1px dashed var(--dsw-alias-border-l1);
  border-radius:7px;padding:10px;text-align:center}
.dcal-loosehead{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--dsw-alias-label-secondary);
  letter-spacing:.04em;padding:2px 2px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);margin-bottom:8px}
.dcal-loosehead b{font-weight:600;font-size:11px;color:var(--dsw-alias-label-primary);letter-spacing:.02em}
/* one compact menu for "new goal / new box", so the header stays quiet */
.dcal-menu{position:relative;display:inline-flex}
.dcal-menu[data-pop]{z-index:6}
.dcal-menulist{position:absolute;top:calc(100% + 4px);right:0;min-width:132px;z-index:7;
  border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-overlay);
  box-shadow:0 6px 18px rgba(0,0,0,.16);padding:4px;display:flex;flex-direction:column;gap:1px}
.dcal-menuitem{border:0;background:transparent;color:var(--dsw-alias-label-primary);font-size:11.5px;
  text-align:left;padding:5px 8px;border-radius:5px;cursor:pointer;white-space:nowrap}
.dcal-menuitem:hover{background:var(--dcal-hover)}
.dcal-menuitem[data-danger="true"]{color:var(--dsw-alias-state-error-primary)}

/* drawer */
.dcal-mask{position:fixed;inset:0;background:color-mix(in srgb, var(--dsw-alias-bg-base) 55%, transparent);z-index:40}
.dcal-drawer{position:fixed;top:0;right:0;bottom:0;width:340px;max-width:88vw;z-index:41;
  background:var(--dsw-alias-bg-overlay);border-left:1px solid var(--dsw-alias-border-l1);
  display:flex;flex-direction:column;padding:16px;gap:16px;overflow:auto;box-shadow:-8px 0 24px rgba(0,0,0,.12)}
.dcal-drawerhead{display:flex;align-items:center;gap:8px}
.dcal-drawerhead b{font-size:13px}
.dcal-drawersec{display:flex;flex-direction:column;gap:7px}
.dcal-drawersec h5{margin:0;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);
  letter-spacing:.03em;display:flex;align-items:center;gap:6px}
.dcal-drawersec h5 span{font-weight:400}
.dcal-poolitem,.dcal-routineitem{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;padding:5px 8px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2)}
.dcal-poolitem span,.dcal-routineitem span{flex:1;min-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcal-poolitem em{font-style:normal;font-size:10px;color:var(--dsw-alias-label-secondary)}
.dcal-inputdate{width:126px;flex:none;font-size:11px;padding:3px 6px;min-height:26px}
.dcal-drawerhint{font-size:10.5px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.dcal-weekrow{display:grid;grid-template-columns:70px minmax(0,1fr) auto;gap:6px;font-size:11px;align-items:center;
  color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;padding:2px 0}
.dcal-weekrow span:nth-child(2){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcal-weekrow[data-today="true"]{color:var(--dsw-alias-label-primary);font-weight:600}
.dcal-weekrow[data-done="true"] span:last-child{color:var(--dsw-alias-state-success-primary)}
.dcal-emptyblock{font-size:11px;color:var(--dsw-alias-label-secondary);padding:8px 2px}
`

    /* ------------------------------------------------------------------ dates */

    const pad = value => String(value).padStart(2, '0')
    const todayString = () => {
      const date = new Date()
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }
    const parse = day => {
      const [year, month, date] = day.split('-').map(Number)
      return new Date(year, month - 1, date)
    }
    const format = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    const shift = (day, count) => {
      const date = parse(day)
      date.setDate(date.getDate() + count)
      return format(date)
    }
    const weekStart = day => {
      const date = parse(day)
      const index = (date.getDay() + 6) % 7
      return shift(day, -index)
    }
    const weekEnd = day => shift(weekStart(day), 6)
    const monthStart = day => `${day.slice(0, 8)}01`
    const monthEnd = day => {
      const date = parse(monthStart(day))
      date.setMonth(date.getMonth() + 1, 0)
      return format(date)
    }
    const sameMonth = (day, month) => day.slice(0, 7) === month.slice(0, 7)
    const dayLabel = day => {
      const date = parse(day)
      return `${date.getMonth() + 1}月${date.getDate()}日 周${WEEKDAYS[(date.getDay() + 6) % 7]}`
    }
    const minutes = time => {
      const [hour, minute] = time.split(':').map(Number)
      return hour * 60 + minute
    }
    const duration = (start, end) => Math.max(0, minutes(end) - minutes(start))

    /* --------------------------------------------------------------- markdown */

    /**
     * A deliberately small markdown renderer: headings, unordered/ordered lists,
     * blockquotes, fenced code, horizontal rules, and inline `code` / **bold** /
     * *italic* / [links](url). It exists because the snapshots and ideas are
     * stored as plain markdown, and a wall of raw `##` / `-` markers reads as
     * noise — but a full markdown engine would be a dependency this bundle does
     * not have, and a rich text editor would rewrite what the user typed.
     *
     * Two rules keep it honest:
     * - The stored text is never changed. Rendering is a read-time view only, and
     *   clicking it returns to the raw textarea.
     * - Anything it does not understand is shown verbatim, never swallowed.
     *
     * @returns an array of element nodes (never a string), so callers can nest it.
     */
    function renderInline(line, keyPrefix) {
      // One pass over the inline syntaxes, in precedence order: code first so its
      // contents are protected, then links, then emphasis.
      const nodes = []
      const pattern = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g
      let cursor = 0
      let match
      let index = 0
      while ((match = pattern.exec(line)) !== null) {
        if (match.index > cursor) nodes.push(line.slice(cursor, match.index))
        const key = `${keyPrefix}-i${index}`
        index += 1
        if (match[1] !== undefined) {
          nodes.push(h('code', { key, className: 'dcal-mdcode' }, match[1]))
        } else if (match[2] !== undefined) {
          nodes.push(h('a', {
            key, className: 'dcal-mdlink', href: match[3], target: '_blank', rel: 'noreferrer noopener',
          }, match[2]))
        } else if (match[4] !== undefined) {
          nodes.push(h('b', { key }, match[4]))
        } else {
          nodes.push(h('i', { key }, match[5]))
        }
        cursor = match.index + match[0].length
      }
      if (cursor < line.length) nodes.push(line.slice(cursor))
      return nodes.length === 0 ? [''] : nodes
    }

    function renderMarkdown(source) {
      const lines = String(source ?? '').replace(/\r\n/g, '\n').split('\n')
      const out = []
      let index = 0
      let paragraph = []
      const flush = () => {
        if (paragraph.length === 0) return
        // Soft line breaks inside a paragraph stay visible: people write ideas as
        // short lines, and joining them into one run would hide that shape.
        out.push(h('p', { key: `p${out.length}`, className: 'dcal-mdp' },
          renderInline(paragraph.join('\n'), `p${out.length}`)))
        paragraph = []
      }
      while (index < lines.length) {
        const line = lines[index]
        const fence = line.match(/^\s*```(.*)$/)
        if (fence !== null) {
          flush()
          const body = []
          index += 1
          while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
            body.push(lines[index])
            index += 1
          }
          index += 1
          out.push(h('pre', { key: `pre${out.length}`, className: 'dcal-mdpre' }, body.join('\n')))
          continue
        }
        if (/^\s*$/.test(line)) {
          flush()
          index += 1
          continue
        }
        const heading = line.match(/^(#{1,6})\s+(.*)$/)
        if (heading !== null) {
          flush()
          const level = heading[1].length
          out.push(h(`h${Math.min(level + 2, 6)}`, {
            key: `h${out.length}`, className: 'dcal-mdh', 'data-level': String(level),
          }, renderInline(heading[2].trim(), `h${out.length}`)))
          index += 1
          continue
        }
        if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
          flush()
          out.push(h('hr', { key: `hr${out.length}`, className: 'dcal-mdhr' }))
          index += 1
          continue
        }
        // A list block: consecutive items of the same kind, no blank line between.
        const bullet = line.match(/^\s*[-*+]\s+(.*)$/)
        const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/)
        if (bullet !== null || numbered !== null) {
          flush()
          const ordered = numbered !== null && bullet === null
          const items = []
          while (index < lines.length) {
            const current = lines[index]
            const hit = ordered ? current.match(/^\s*\d+[.)]\s+(.*)$/) : current.match(/^\s*[-*+]\s+(.*)$/)
            if (hit === null) break
            items.push(h('li', { key: `li${out.length}-${items.length}` },
              renderInline(hit[1], `li${out.length}-${items.length}`)))
            index += 1
          }
          out.push(h(ordered ? 'ol' : 'ul', { key: `list${out.length}`, className: 'dcal-mdlist' }, items))
          continue
        }
        const quote = line.match(/^\s*>\s?(.*)$/)
        if (quote !== null) {
          flush()
          const body = []
          while (index < lines.length) {
            const hit = lines[index].match(/^\s*>\s?(.*)$/)
            if (hit === null) break
            body.push(hit[1])
            index += 1
          }
          out.push(h('blockquote', { key: `q${out.length}`, className: 'dcal-mdquote' },
            renderInline(body.join('\n'), `q${out.length}`)))
          continue
        }
        paragraph.push(line)
        index += 1
      }
      flush()
      return out.length === 0 ? [h('p', { key: 'blank', className: 'dcal-mdp' }, '')] : out
    }

    /** The plain-text preview of a markdown string, for one-line summaries. */
    function markdownLine(source, limit = 60) {
      const flat = String(source ?? '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(line => line.replace(/^\s*(#{1,6}|[-*+]|\d+[.)])\s+/, '').trim())
        .filter(line => line.length > 0 && !/^```/.test(line) && !/^\s*([-*_])\s*\1\s*\1/.test(line))
        .join(' · ')
      return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
    }

    /* -------------------------------------------------------------------- api */

    async function request(url, init) {
      const response = await fetch(url, { credentials: 'same-origin', ...init })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (payload === null || typeof payload !== 'object') throw new Error(`HTTP ${response.status}`)
      if (payload.ok === false) throw new Error(payload.message || payload.code || 'request failed')
      return payload
    }

    const api = {
      state: (from, to) => request(`${API}?from=${from}&to=${to}`),
      act: (action, payload = {}) => request(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      }),
    }

    /* ---------------------------------------------------------------- components */

    /** Sidebar rail icon; the sidebar itself owns the button and the selection. */
    function PanelIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 20
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        style: { opacity: props?.active === false ? 0.8 : 1 },
      },
      h('rect', { x: 2, y: 3, width: 12, height: 11, rx: 2 }),
      h('path', { d: 'M2 6.5h12M5.5 2v2.5M10.5 2v2.5' }),
      h('path', { d: 'M5 9.5h2M9 9.5h2M5 12h2' }))
    }

    /**
     * One block row: the title and the meta are the only things at rest, and the
     * checkbox completes in one tap. Everything else is one click away in the
     * inline editor, so the timeline itself stays quiet.
     */
    function BlockCard(props) {
      const { block, goal, open, busy, onSelect, onToggle, onDragStart } = props
      const kind = KIND_MAP.get(block.kind) ?? KIND_MAP.get('learn')
      const length = duration(block.start, block.end)
      const records = Array.isArray(block.records) ? block.records : []
      const latest = records.length > 0 ? records[records.length - 1] : null
      return h('div', {
        className: 'dcal-block',
        role: 'button',
        tabIndex: 0,
        draggable: true,
        style: { borderLeftColor: kind.color },
        'data-open': open === true,
        'data-done': block.status === 'done',
        'aria-label': `${block.start} 到 ${block.end} ${block.title}`,
        onClick: () => onSelect(block),
        onKeyDown: event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect(block)
          }
        },
        onDragStart: event => onDragStart(event, block),
      },
      h('div', { className: 'dcal-blockmain' },
        h('div', { className: 'dcal-blocktitle' }, block.title),
        h('div', { className: 'dcal-meta' },
          h('span', null, `${block.start}–${block.end}`),
          h('span', null, `· ${length} 分钟`),
          h('span', { className: 'dcal-chip' }, kind.label),
          goal === null || goal === undefined
            ? null
            : h('span', {
              className: 'dcal-chip',
              title: `目标：${goal.title}`,
              style: { display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            },
            h('i', { className: 'dcal-dot', style: { background: goal.color ?? 'var(--dsw-alias-brand-primary)' } }),
            goal.title),
          block.source === 'ai' ? h('span', { className: 'dcal-chip', title: 'AI 排的草稿，可拖动或删除' }, 'AI') : null,
          block.source === 'routine' ? h('span', { className: 'dcal-chip', title: '固定锚点：每天都会出现在这个槽' }, '固定') : null,
          latest === null
            ? null
            : h('span', {
              className: 'dcal-chip',
              title: `这块里有 ${records.length} 条记录。最近一条：${latest.text.slice(0, 60)}`,
            }, `记录 ${records.length}`))),
      h('button', {
        type: 'button',
        className: 'dcal-check',
        'data-on': block.status === 'done',
        title: block.status === 'done' ? '标记为未完成' : '完成，可以顺手记一句学到什么',
        'aria-label': block.status === 'done' ? '标记为未完成' : '标记完成',
        disabled: busy,
        onClick: event => {
          event.stopPropagation()
          onToggle(block)
        },
      }, '✓'))
    }

    /**
     * The inline editor: it opens under the block it edits, so the surrounding
     * day stays visible and the user never loses their place.
     */
    function BlockEditor(props) {
      const {
        block, goals, busy, today, onClose, onSave, onDelete, onPool, onRoutine,
        onRecordAdd, onRecordEdit, onRecordDelete,
      } = props
      const [title, setTitle] = useState(block.title)
      const [kind, setKind] = useState(block.kind)
      const [goalId, setGoalId] = useState(block.goalId ?? '')
      const [note, setNote] = useState(block.note ?? '')
      const [start, setStart] = useState(block.start)
      const [end, setEnd] = useState(block.end)
      const [recordDraft, setRecordDraft] = useState('')
      const [editingRecord, setEditingRecord] = useState(null)
      const [recordEditDraft, setRecordEditDraft] = useState('')
      const [savingRecord, setSavingRecord] = useState(false)
      const records = Array.isArray(block.records) ? block.records : []
      const bad = end <= start
      /**
       * A line typed but not yet committed must not vanish when the block is
       * saved, collapsed, or the request is still in flight.
       */
      const flushRecord = async () => {
        const body = recordDraft.trim()
        if (body.length === 0) return true
        if (busy) return false
        const saved = await onRecordAdd(body)
        if (saved !== false) setRecordDraft(current => (current === recordDraft ? '' : current))
        return saved !== false
      }
      const addRecord = flushRecord
      const beginEditRecord = record => {
        setEditingRecord(record.id)
        setRecordEditDraft(record.text)
      }
      const cancelEditRecord = () => {
        setEditingRecord(null)
        setRecordEditDraft('')
      }
      const saveEditRecord = async () => {
        const body = recordEditDraft.trim()
        if (editingRecord === null || body.length === 0) return true
        if (savingRecord || busy) return false
        setSavingRecord(true)
        try {
          const saved = await onRecordEdit(editingRecord, body)
          if (saved !== false) cancelEditRecord()
          return saved !== false
        } finally {
          setSavingRecord(false)
        }
      }
      // Closing or saving the block must commit an in-progress record edit too,
      // just as it already commits a new line still in the box.
      const flushEdits = async () => {
        if (editingRecord === null) return true
        return saveEditRecord()
      }
      const save = async () => {
        if (title.trim().length === 0 || bad) return
        if (!(await flushRecord())) return
        if (!(await flushEdits())) return
        onSave({ title: title.trim(), kind, goal_id: goalId || null, note, start, end })
      }
      const close = async () => {
        if (!(await flushRecord())) return
        if (!(await flushEdits())) return
        onClose()
      }
      const stamp = at => {
        const date = new Date(at)
        if (Number.isNaN(date.getTime())) return ''
        const two = value => String(value).padStart(2, '0')
        const clock = `${two(date.getHours())}:${two(date.getMinutes())}`
        const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
        return day === today ? clock : `${Number(day.slice(5, 7))}/${Number(day.slice(8))} ${clock}`
      }
      return h('div', { className: 'dcal-editor', onClick: event => event.stopPropagation() },
        h('div', { className: 'dcal-editorrow' },
          h('input', {
            className: 'dcal-input dcal-inputtitle',
            value: title,
            'aria-label': '标题',
            onChange: event => setTitle(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter') save()
              if (event.key === 'Escape') {
                event.stopPropagation()
                close()
              }
            },
          }),
          h('input', {
            className: 'dcal-input dcal-inputtime', type: 'time', value: start, 'aria-label': '开始时间',
            onChange: event => setStart(event.target.value),
          }),
          h('span', { className: 'dcal-hint' }, '–'),
          h('input', {
            className: 'dcal-input dcal-inputtime', type: 'time', value: end, 'aria-label': '结束时间',
            onChange: event => setEnd(event.target.value),
          })),
        bad ? h('div', { className: 'dcal-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, '结束时间要晚于开始时间') : null,
        h('div', { className: 'dcal-editorrow' },
          h('select', {
            className: 'dcal-select', style: { width: 92 }, value: kind, 'aria-label': '类型',
            onChange: event => setKind(event.target.value),
          }, KINDS.map(([id, label]) => h('option', { key: id, value: id }, label))),
          h('select', {
            className: 'dcal-select', style: { width: 130 }, value: goalId, 'aria-label': '挂到目标',
            onChange: event => setGoalId(event.target.value),
          },
          h('option', { value: '' }, '不挂目标'),
          goals.map(goal => h('option', { key: goal.id, value: goal.id }, goal.title))),
          h('input', {
            className: 'dcal-input', style: { flex: 1, minWidth: 120 }, value: note, placeholder: '备注（只一条，保存时更新）',
            'aria-label': '备注', onChange: event => setNote(event.target.value),
          })),
        h('div', { className: 'dcal-actions' },
          h('button', { type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy || bad, onClick: save }, '保存'),
          h('button', { type: 'button', className: 'dcal-btn', disabled: busy, onClick: close }, '收起'),
          h('button', { type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy, onClick: onPool }, '放回池子'),
          h('button', {
            type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy || block.source === 'routine',
            title: '每天自动出现在这个槽',
            onClick: onRoutine,
          }, block.source === 'routine' ? '已是固定块' : '设为每日固定'),
          h('span', { className: 'dcal-spacer' }),
          h('button', { type: 'button', className: 'dcal-btn', 'data-danger': true, disabled: busy, onClick: onDelete }, '删除')),
        h('div', { className: 'dcal-records' },
          h('div', { className: 'dcal-recordshead' },
            h('b', null, records.length > 0 ? `块记录 ${records.length}` : '块记录'),
            h('span', null, records.length > 0
              ? '回车就存，带时间；和备注、右栏记录是分开的'
              : '写在这一块里的记录：回车就存，带时间')),
          h('div', { className: 'dcal-recordinput' },
            h('input', {
              className: 'dcal-input',
              value: recordDraft,
              placeholder: '这一块发生了什么？回车记下',
              'aria-label': '写一条这一块的记录',
              onChange: event => setRecordDraft(event.target.value),
              onKeyDown: event => {
                // Enter confirms a pinyin candidate too; that key must not also
                // commit a half-written line.
                if (event.key !== 'Enter') return
                if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return
                event.preventDefault()
                addRecord()
              },
            }),
            h('button', {
              type: 'button', className: 'dcal-btn', 'data-primary': true,
              disabled: busy || recordDraft.trim().length === 0,
              onClick: addRecord,
            }, '记下')),
          records.length === 0
            ? h('div', { className: 'dcal-recordnone' }, '还没有记录。')
            : h('div', { className: 'dcal-recordlist' },
              [...records].reverse().map(record => (editingRecord === record.id
                ? h('div', { key: record.id, className: 'dcal-recorditem dcal-recordedit' },
                  h('span', { className: 'dcal-recordtime', title: stamp(record.at) }, stamp(record.at)),
                  h('input', {
                    className: 'dcal-input', style: { flex: 1, minWidth: 120 },
                    value: recordEditDraft, 'aria-label': '修改这条记录',
                    onChange: event => setRecordEditDraft(event.target.value),
                    onKeyDown: event => {
                      if (event.key === 'Escape') {
                        event.stopPropagation()
                        cancelEditRecord()
                        return
                      }
                      // Guard the pinyin candidate key, just as the add box does.
                      if (event.key !== 'Enter') return
                      if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return
                      event.preventDefault()
                      saveEditRecord()
                    },
                  }),
                  h('button', {
                    type: 'button', className: 'dcal-btn', 'data-primary': true, 'aria-label': '保存这条记录的修改',
                    disabled: busy || savingRecord || recordEditDraft.trim().length === 0,
                    onClick: saveEditRecord,
                  }, '保存'),
                  h('button', {
                    type: 'button', className: 'dcal-btn', 'data-quiet': true,
                    disabled: busy || savingRecord, onClick: cancelEditRecord,
                  }, '取消'))
                : h('div', { key: record.id, className: 'dcal-recorditem' },
                  h('span', { className: 'dcal-recordtime', title: stamp(record.at) }, stamp(record.at)),
                  h('span', { className: 'dcal-recordtext' }, record.text),
                  record.source === 'ai' ? h('span', { className: 'dcal-chip', title: 'AI 记的一条' }, 'AI') : null,
                  h('div', { className: 'dcal-recordactions' },
                    h('button', {
                      type: 'button', className: 'dcal-recordeditbtn', disabled: busy || savingRecord,
                      title: '修改这条记录（时间不变）', 'aria-label': '修改这条记录',
                      onClick: () => beginEditRecord(record),
                    }, '改'),
                    h('button', {
                      type: 'button', className: 'dcal-recorddel', disabled: busy || savingRecord,
                      title: '删除这条记录（可撤销）', 'aria-label': '删除这条记录',
                      onClick: () => onRecordDelete(record),
                    }, '×'))))))))
    }

    /** After a block is checked off, offer exactly one optional line. */
    function LearnPrompt(props) {
      const { onSave, onSkip, busy } = props
      const [text, setText] = useState('')
      const submit = () => {
        if (text.trim().length === 0) onSkip()
        else onSave(text.trim())
      }
      return h('div', { className: 'dcal-prompt' },
        h('div', { className: 'dcal-promptq' }, '记一句今天学到的？它会变成第 2 / 4 / 8 天回来的复习。'),
        h('input', {
          className: 'dcal-input',
          autoFocus: true,
          value: text,
          placeholder: '比如「闭包捕获的是变量不是值」',
          'aria-label': '今天学到什么',
          onChange: event => setText(event.target.value),
          onKeyDown: event => {
            if (event.key === 'Enter') submit()
            if (event.key === 'Escape') onSkip()
          },
        }),
        h('div', { className: 'dcal-actions' },
          h('button', { type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy, onClick: submit }, '保存并完成'),
          h('button', { type: 'button', className: 'dcal-btn', onClick: onSkip }, '跳过')))
    }

    function AddRow(props) {
      const { window, busy, onCancel, onSubmit } = props
      const [title, setTitle] = useState('')
      const [start, setStart] = useState(window[0])
      const [end, setEnd] = useState(window[1])
      const bad = end <= start
      const submit = () => {
        if (title.trim().length === 0 || bad) return
        onSubmit(title.trim(), start, end)
      }
      return h('div', { className: 'dcal-addrow' },
        h('div', { className: 'dcal-field', style: { flex: 1, minWidth: 130 } },
          h('input', {
            className: 'dcal-input',
            autoFocus: true,
            value: title,
            placeholder: '这一块做什么？回车排进去',
            'aria-label': '这一块做什么',
            onChange: event => setTitle(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter') submit()
              if (event.key === 'Escape') onCancel()
            },
          })),
        h('input', {
          className: 'dcal-input dcal-inputtime', type: 'time', value: start, 'aria-label': '开始时间',
          onChange: event => setStart(event.target.value),
        }),
        h('span', { className: 'dcal-hint' }, '–'),
        h('input', {
          className: 'dcal-input dcal-inputtime', type: 'time', value: end, 'aria-label': '结束时间',
          onChange: event => setEnd(event.target.value),
        }),
        h('button', {
          type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy || bad,
          onClick: submit,
        }, '排进'),
        h('button', { type: 'button', className: 'dcal-btn', 'data-quiet': true, onClick: onCancel }, '取消'))
    }

    function ReviewStrip(props) {
      const { items, busy, onDone } = props
      const [open, setOpen] = useState(false)
      if (items.length === 0) return null
      return h('div', { className: 'dcal-reviews' },
        h('div', { className: 'dcal-reviewshead' },
          h('b', null, `复习 ${items.length} 条`),
          h('span', { className: 'dcal-hint' }, '间隔是 2 / 4 / 8 天'),
          h('span', { className: 'dcal-spacer' }),
          h('button', {
            type: 'button', className: 'dcal-btn', 'data-quiet': true,
            onClick: () => setOpen(value => !value),
          }, open ? '收起' : '展开')),
        open
          ? h('div', { className: 'dcal-reviewlist' },
            items.map(item => h('div', { key: item.id, className: 'dcal-reviewitem' },
              h('span', { title: item.title }, item.title),
              item.learned ? h('span', { className: 'dcal-hint', title: item.learned }, item.learned.slice(0, 24)) : null,
              h('button', {
                type: 'button', className: 'dcal-btn', disabled: busy,
                onClick: () => onDone(item),
              }, '复习完'))))
          : null)
    }

    function DayView(props) {
      const {
        state, cursor, selectedId, adding, learning, overKey, windows, busy,
        onSelect, onToggle, onLearn, onCancelLearn, onSave, onDelete, onPool, onRoutine, onReview,
        onRecordAdd, onRecordEdit, onRecordDelete,
        onAdd, onAddStart, onDragStart, onDrop, onDragOver, onDragLeave,
      } = props
      const day = state.days[cursor] ?? { blocks: [] }
      const goalOf = id => (state.goals ?? []).find(goal => goal.id === id) ?? null
      return h('div', null,
        h(ReviewStrip, { items: state.reviewsDue ?? [], busy, onDone: onReview }),
        PERIODS.map(([period, label]) => {
          const inPeriod = day.blocks.filter(block => block.period === period)
          const span = inPeriod.length === 0
            ? '空着'
            : `${inPeriod[0].start}–${inPeriod[inPeriod.length - 1].end}`
          return h('section', { key: period, className: 'dcal-period' },
            h('div', { className: 'dcal-periodhead' },
              h('span', { className: 'dcal-periodlabel' }, label),
              h('span', { className: 'dcal-periodmeta' }, `${inPeriod.length}/2 块 · ${span}`)),
            SLOTS.map(slot => {
              const key = `${cursor}|${period}|${slot}`
              const block = day.blocks.find(candidate => candidate.period === period && candidate.slot === slot)
              const window = windows[`${period}:${slot}`] ?? ['09:00', '10:00']
              const isOpen = block !== undefined && selectedId === block.id
              return h('div', {
                key: slot,
                className: 'dcal-row',
                'data-over': overKey === key,
                onDragOver: event => onDragOver(event, key),
                onDragLeave: () => onDragLeave(key),
                onDrop: event => onDrop(event, cursor, period, slot),
              },
              h('div', { className: 'dcal-time' },
                h('b', null, block === undefined ? window[0] : block.start),
                h('span', null, block === undefined ? window[1] : block.end)),
              h('div', { className: 'dcal-zone' },
                block === undefined
                  ? (adding === key
                    ? h(AddRow, {
                      key: 'add', window, busy,
                      onCancel: () => onAddStart(null),
                      onSubmit: (title, from, to) => onAdd(cursor, period, slot, title, from, to),
                    })
                    : h('button', {
                      type: 'button', className: 'dcal-empty', onClick: () => onAddStart(key),
                    },
                    h('i', null, '＋'),
                    h('span', null, '排进这一块'),
                    h('em', null, `${window[0]}–${window[1]}`)))
                  : h(BlockCard, {
                    block,
                    goal: goalOf(block.goalId),
                    open: isOpen,
                    busy,
                    onSelect,
                    onToggle,
                    onDragStart,
                  }),
                block !== undefined && isOpen
                  ? h(BlockEditor, {
                    key: `editor-${block.id}`,
                    block,
                    goals: state.goals ?? [],
                    busy,
                    today: state.today,
                    onClose: () => onSelect(null),
                    onSave: fields => onSave(block, fields),
                    onDelete: () => onDelete(block),
                    onPool: () => onPool(block),
                    onRoutine: () => onRoutine(block),
                    onRecordAdd: text => onRecordAdd(block, text),
                    onRecordEdit: (recordId, text) => onRecordEdit(block, recordId, text),
                    onRecordDelete: record => onRecordDelete(block, record),
                  })
                  : null,
                block !== undefined && learning === block.id
                  ? h(LearnPrompt, {
                    key: `learn-${block.id}`,
                    busy,
                    onSave: text => onLearn(block, text),
                    onSkip: () => onCancelLearn(block),
                  })
                  : null))
            }))
        }),
        h('div', {
          className: 'dcal-hint',
          style: { marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 },
        },
        h('span', null, `${day.blocks.length}/6 块已排 · 完成 ${day.done ?? 0} 块`),
        h('span', { className: 'dcal-spacer' }),
        day.blocks.length === 0
          ? h('span', null, '空着的一天也可以：先排一块最想做的。')
          : null))
    }

    function WeekView(props) {
      const {
        state, start, overKey, windows,
        onSelect, onPickSlot, onDragStart, onDrop, onDragOver, onDragLeave,
      } = props
      return h('div', { className: 'dcal-weekscroll' },
        h('div', { className: 'dcal-week' },
          h('div', { className: 'dcal-weekhead' },
            h('div', null),
            Array.from({ length: 7 }, (_, index) => {
              const day = shift(start, index)
              const value = state.days[day] ?? { blocks: [] }
              const done = value.blocks.filter(block => block.status === 'done').length
              return h('div', {
                key: day,
                className: 'dcal-weekday',
                'data-today': day === state.today,
              },
              `${day.slice(5, 7)}/${day.slice(8)} 周${WEEKDAYS[index]}`,
              h('b', null, `${done}/${value.blocks.length}`),
              h('em', null, day === state.today ? '今天' : ''))
            })),
          PERIODS.map(([period, label]) => h(React.Fragment, { key: period },
            SLOTS.map(slot => {
              const window = windows[`${period}:${slot}`] ?? ['09:00', '10:00']
              return h('div', { key: `${period}-${slot}`, className: 'dcal-weekgrid' },
                h('div', { className: 'dcal-weekslotlabel' }, `${label} ${window[0]}`),
                Array.from({ length: 7 }, (_, index) => {
                  const day = shift(start, index)
                  const key = `${day}|${period}|${slot}`
                  const block = (state.days[day]?.blocks ?? []).find(candidate =>
                    candidate.period === period && candidate.slot === slot)
                  return h('button', {
                    key,
                    type: 'button',
                    className: 'dcal-weekcell',
                    'data-over': overKey === key,
                    'data-today': day === state.today,
                    'data-empty': block === undefined,
                    onClick: () => (block === undefined
                      ? onPickSlot(day, period, slot)
                      : onSelect(block, day)),
                    onDragOver: event => onDragOver(event, key),
                    onDragLeave: () => onDragLeave(key),
                    onDrop: event => onDrop(event, day, period, slot),
                  },
                  block === undefined
                    ? '＋'
                    : h('div', {
                      className: 'dcal-weekitem',
                      draggable: true,
                      'data-done': block.status === 'done',
                      style: { borderLeftColor: (KIND_MAP.get(block.kind) ?? KIND_MAP.get('learn')).color },
                      title: block.title,
                      onDragStart: event => onDragStart(event, block),
                    }, block.title))
                }))
            }))),
          h('div', { className: 'dcal-hint', style: { marginTop: 8 } },
            '空单元格点 ＋ 会跳到那一天的日视图并打开输入；块可以直接跨天拖。')))
    }

    function MonthView(props) {
      const { state, cursor, onPick } = props
      const first = monthStart(cursor)
      const gridStart = weekStart(first)
      const cells = Array.from({ length: 42 }, (_, index) => shift(gridStart, index))
      return h('div', null,
        h('div', { className: 'dcal-monthhead' },
          WEEKDAYS.map(label => h('div', { key: label }, label))),
        h('div', { className: 'dcal-month' },
          cells.map(day => {
            const value = state.days[day] ?? { blocks: [] }
            return h('button', {
              key: day,
              type: 'button',
              className: 'dcal-mcell',
              'data-outside': !sameMonth(day, cursor),
              'data-today': day === state.today,
              onClick: () => onPick(day),
            },
            h('div', { className: 'dcal-mtop' },
              h('span', null, String(Number(day.slice(8)))),
              h('span', { className: 'dcal-hint' }, value.blocks.length > 0 ? `${value.done ?? 0}/${value.blocks.length}` : '')),
            h('div', { className: 'dcal-mdots' },
              value.blocks.slice(0, 6).map(block => h('i', {
                key: block.id,
                style: { background: (KIND_MAP.get(block.kind) ?? KIND_MAP.get('learn')).color, opacity: block.status === 'done' ? 0.45 : 1 },
              }))),
            value.blocks.length > 0
              ? h('div', { className: 'dcal-mmore' }, value.blocks[0].title)
              : null)
          })))
    }

    /**
     * The movement summary sits at the bottom-left of the day, not in the rail:
     * one line, one action, and the week's dose. Detail is behind one click, and
     * the long-term plan lives in the 待办 drawer where planning belongs.
     */
    function MovementBar(props) {
      const { body, busy, onDone } = props
      const [open, setOpen] = useState(false)
      return h('div', { className: 'dcal-movebarwrap' },
        h('div', { className: 'dcal-movebar' },
          h('div', { className: 'dcal-movebarrow' },
            h('span', { className: 'dcal-movebarlabel' }, '今日运动'),
            h('b', null, body.item.title),
            h('span', { className: 'dcal-chip' }, body.item.place),
            h('span', { className: 'dcal-hint' }, `${body.item.minutes} 分钟 · ${body.item.intensity}强度`),
            h('span', { className: 'dcal-spacer' }),
            body.done
              ? h(React.Fragment, null,
                h('span', { className: 'dcal-doneflag' },
                  `✓ 已记录${body.level === 'light' ? '（偏轻）' : ''}`),
                h('button', {
                  type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy,
                  onClick: () => onDone({ done: false }),
                }, '撤销'))
              : h(React.Fragment, null,
                h('button', {
                  type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy,
                  onClick: () => onDone({}),
                }, '做完了'),
                h('button', {
                  type: 'button', className: 'dcal-btn', disabled: busy,
                  title: `${body.item.lighter.title} · ${body.item.lighter.minutes} 分钟`,
                  onClick: () => onDone({ level: 'light' }),
                }, '偏轻')),
            h('button', {
              type: 'button', className: 'dcal-btn', 'data-quiet': true,
              onClick: () => setOpen(value => !value),
            }, open ? '收起' : '详情')),
          h('div', { className: 'dcal-movebarmeta' },
            `本周 有氧 ${body.stats.aerobic.done}/${body.stats.aerobic.target} 分钟 · `
            + `力量 ${body.stats.strength.done}/${body.stats.strength.target} 次 · `
            + `高强度 ${body.stats.vigorous.done}/${body.stats.vigorous.target} 次`
            + (body.deload ? ' · 减量周' : '')),
          open
            ? h('div', { className: 'dcal-movebardetail' },
              h('div', null, body.item.detail),
              h('div', { className: 'dcal-movewhy' }, body.why),
              body.item.warmup
                ? h('div', null, `热身：${body.item.warmup}`)
                : null,
              body.item.circuit
                ? h('div', { className: 'dcal-movecircuit' },
                  `${body.item.circuit.work} 做 / ${body.item.circuit.rest} 歇 × ${body.item.circuit.rounds} 轮`)
                : null,
              h('ol', { className: 'dcal-movesteps' },
                (body.item.steps ?? []).map((step, index) => h('li', { key: `${index}-${step.name}`, className: 'dcal-movestep' },
                  h('div', { className: 'dcal-movestephead' },
                    h('b', null, step.name),
                    h('span', { className: 'dcal-movehint' }, step.dose)),
                  h('div', { className: 'dcal-movecue' }, step.cue)))),
              body.item.cooldown
                ? h('div', null, `放松：${body.item.cooldown}`)
                : null,
              h('div', null, `器材：${body.item.equipment}`),
              body.item.outdoor !== null && body.item.outdoor !== undefined
                ? h('div', null, `出得去就换成：${body.item.outdoor.title} —— ${body.item.outdoor.detail}`)
                : h('div', null, '今天这一天不需要出门，室内就能做完。'),
              h('div', null, `偏轻：${body.item.lighter.title} · ${body.item.lighter.minutes} 分钟 —— ${body.item.lighter.detail}`),
              h('div', null, `昨天 ${body.yesterday.done ? '✓ ' : '— '}${body.yesterday.title}`),
              h('div', { className: 'dcal-hint' }, body.rationale))
            : null))
    }

    /**
     * The focus timer that lives in the left sidebar, under the session list and
     * above the account row — the empty stretch the user pointed at.
     *
     * It is deliberately not part of the calendar panel: the point of a timer is
     * to stay visible while you are doing something else in the app (chatting,
     * reading, another panel). A dock inside the calendar only works while the
     * calendar is open, which is the opposite of when it is needed.
     *
     * The big number counts DOWN. The goal-gradient effect (Kahneman & Tversky
     * 1979; Kivetz, Urminsky & Zheng 2006) shows effort accelerates as the
     * perceived endpoint gets closer, so a shrinking number keeps the end in sight
     * and pulls effort forward; an elapsed count-up invites a look at how much has
     * already been done, which is the moment people switch away. Timeboxing and
     * Pomodoro both count toward a fixed end for the same reason. Invested time is
     * still kept visible as a filling bar plus a small line, which restores the
     * sense of progress without competing for the headline.
     *
     * The sidebar has no calendar cursor, so this always describes TODAY. That is
     * the right scope: "what am I supposed to be doing right now" is only ever a
     * question about today.
     */
    /**
     * Which block the timer is about, and in what state. Pure, so it can be
     * checked without a DOM: the smoke test drives this directly.
     *
     * A block that ended a few minutes ago still owns the timer. Jumping to the
     * next block an instant after the deadline would erase the one moment this
     * window exists to announce, and would make the overtime state unreachable.
     */
    const GRACE_MINUTES = 45
    function focusOf(blocks, nowMinutes) {
      const sorted = [...blocks]
        .sort((left, right) => minutes(left.start) - minutes(right.start) || minutes(left.end) - minutes(right.end))
      const running = sorted.find(block =>
        nowMinutes >= minutes(block.start) && nowMinutes < minutes(block.end))
      const justOver = running === undefined
        ? sorted
          .filter(block => block.status !== 'done'
            && nowMinutes >= minutes(block.end) && nowMinutes - minutes(block.end) <= GRACE_MINUTES)
          .sort((left, right) => minutes(right.end) - minutes(left.end))[0]
        : undefined
      const current = running ?? justOver
      const next = sorted.find(block => minutes(block.start) > nowMinutes)
      const focus = current ?? next
      if (focus === undefined) return { blocks: sorted, current, next, focus: undefined }
      const total = Math.max(1, minutes(focus.end) - minutes(focus.start))
      const elapsed = nowMinutes - minutes(focus.start)
      const remaining = minutes(focus.end) - nowMinutes
      const progress = Math.min(100, Math.max(0, (elapsed / total) * 100))
      const isOver = current !== undefined && elapsed > total
      const state = current === undefined
        ? 'idle'
        : isOver ? 'over'
          : focus.status === 'done' ? 'done'
            : progress >= 85 ? 'ending' : 'running'
      return { blocks: sorted, current, next, focus, total, elapsed, remaining, progress, isOver, state }
    }

    /**
     * Seconds appear only in the last five minutes. Above that the digit would
     * change 60 times a minute in the largest type on screen — the only
     * continuously moving element in the panel — which reads as pressure rather
     * than information. In the final stretch the seconds are the point, so they
     * come back.
     */
    function countdownText(value) {
      if (!Number.isFinite(value)) return '--'
      const total = Math.max(0, Math.round(value))
      const hours = Math.floor(total / 3600)
      const rest = total % 3600
      const mm = pad(Math.floor(rest / 60))
      if (hours > 0) return `${hours}:${mm}${total <= 300 ? `:${pad(rest % 60)}` : ''}`
      return total <= 300 ? `${mm}:${pad(rest % 60)}` : `${Math.ceil(total / 60)} 分`
    }

    function SidebarFocus(props) {
      const { onOpenPanel, wide } = props
      // The stylesheet is owned by the calendar panel, which only mounts when the
      // calendar is the selected main panel. The timer lives in the sidebar and is
      // often visible while the panel is closed, so it carries its own copy.
      const shell = children => h(React.Fragment, null, h('style', null, SIDEBAR_CSS), children)
      // `override` lets a caller hand the timer an already-read day (the smoke
      // test does this); production passes nothing and the timer reads it itself.
      // It is read at render time, not only as `useState`'s initial value, so a
      // re-render with a new override is honoured.
      const injected = props.override ?? null
      const [fetched, setFetched] = useState(null)
      const day = injected ?? fetched
      const [failed, setFailed] = useState(false)
      const [now, setNow] = useState(() => Date.now())
      const [acting, setActing] = useState(false)
      const [actionError, setActionError] = useState('')
      // One guard for both the poll and a manual refresh, so a slow reply cannot
      // overwrite a newer one.
      const ticket = useRef(0)
      // The tick is local: a shared clock would re-render the whole sidebar.
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [])

      const load = useCallback(async () => {
        const mine = ++ticket.current
        const today = todayString()
        try {
          const payload = await api.state(today, today)
          if (mine !== ticket.current) return
          const entry = payload?.state?.days?.[today]
          if (entry === undefined) {
            setFailed(true)
            return
          }
          setFailed(false)
          setFetched({ today, entry, windows: payload.state.windows ?? WINDOWS, goals: payload.state.goals ?? [] })
        } catch {
          // A transient read failure keeps the last good countdown instead of
          // replacing a correct number with an error card.
          if (mine === ticket.current && day === null) setFailed(true)
        }
      }, [day])

      useEffect(() => {
        if (injected !== null) return undefined
        load()
        // 30s is enough for a sidebar that only needs block boundaries; the
        // countdown itself is pure arithmetic on top of the local clock.
        const timer = setInterval(load, 30000)
        return () => clearInterval(timer)
      }, [load, injected])

      const span = value => {
        const total = Math.max(0, Math.round(value / 60))
        if (total < 60) return `${total} 分钟`
        return `${Math.floor(total / 60)} 小时${total % 60 > 0 ? ` ${total % 60}` : ''} 分`
      }

      // Past midnight the held day is yesterday's. Fall back to loading rather
      // than count against blocks that belong to another date.
      if (day !== null && day.today !== todayString()) {
        return shell(h('div', { className: 'dcal-side' },
          h('div', { className: 'dcal-sidehead' }, h('b', null, '计时')),
          h('div', { className: 'dcal-sidehint' }, '跨过午夜了，正在读今天的日程…')))
      }

      if (failed || day === null) {
        return shell(h('div', { className: 'dcal-side' },
          h('div', { className: 'dcal-sidehead' },
            h('b', null, '计时'),
            h('span', { className: 'dcal-spacer' }),
            h('button', {
              type: 'button', className: 'dcal-sideicon', title: '重新读取', 'aria-label': '重新读取日程',
              onClick: load,
            }, '↻')),
          failed
            ? h('div', { className: 'dcal-sidehint' }, '日程没读出来，点 ↻ 重试。')
            : h('div', { className: 'dcal-sidehint' }, '正在读取今天的日程…')))
      }

      // A collapsed rail gives the footer actions ~36px; a full card there would
      // be clipped, so show the essential number only.
      if (wide === false) {
        const date = new Date(now)
        const nowMinutes = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60
        const { current, focus, remaining } = focusOf(day.entry.blocks, nowMinutes)
        return shell(h('div', { className: 'dcal-sidenarrow', title: focus === undefined ? '今天没有块' : focus.title },
          h('span', { className: 'dcal-sidenarrowtime' },
            focus === undefined ? '—'
              : current === undefined ? `${Math.max(0, Math.round(minutes(focus.start) - nowMinutes))}`
                : `${Math.max(0, Math.round(remaining))}`),
          h('span', { className: 'dcal-sidenarrowunit' }, focus === undefined ? '' : '分')))
      }

      const date = new Date(now)
      const nowMinutes = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60
      const view = focusOf(day.entry.blocks, nowMinutes)
      const { current, focus, blocks, total, elapsed, remaining, progress, isOver, state: stateOf } = view

      // "Nothing left today" and "nothing planned today" are different facts;
      // saying the first while twelve blocks are behind you is a lie.
      if (focus === undefined) {
        const hadBlocks = blocks.length > 0
        const latest = hadBlocks ? blocks[blocks.length - 1] : null
        return shell(h('div', { className: 'dcal-side' },
          h('div', { className: 'dcal-sidehead' },
            h('b', null, hadBlocks ? '今天排完了' : '计时'),
            h('span', { className: 'dcal-spacer' }),
            h('button', {
              type: 'button', className: 'dcal-sideicon', title: '重新读取', 'aria-label': '重新读取日程',
              onClick: load,
            }, '↻')),
          h('div', { className: 'dcal-sidehint' },
            hadBlocks ? '今天的块都过去了，剩自己安排。' : '今天还没排块。'),
          hadBlocks && latest !== null
            ? h('div', { className: 'dcal-sidemeta' }, `最后一块 ${latest.start}–${latest.end} · ${latest.title}`)
            : null,
          h('div', { className: 'dcal-sideactions' },
            h('button', {
              type: 'button', className: 'dcal-sidebtn', onClick: () => onOpenPanel(),
            }, hadBlocks ? '看今天' : '去排一块'))))
      }

      const kind = KIND_MAP.get(focus.kind) ?? KIND_MAP.get('learn')
      const goal = focus.goalId ? (day.goals ?? []).find(item => item.id === focus.goalId) ?? null : null
      // Overtime is the headline when it happens: a clamped 00:00 hides the one
      // number the state exists to show.
      const bigNumber = current === undefined
        ? countdownText((minutes(focus.start) - nowMinutes) * 60)
        : isOver ? `+${countdownText(-remaining * 60)}` : countdownText(remaining * 60)

      return shell(h('div', { className: 'dcal-side' },
        h('div', { className: 'dcal-sidehead' },
          h('b', null, current === undefined ? '下一块' : isOver ? '该结束了' : '进行中'),
          h('i', { className: 'dcal-dot', style: { background: kind.color } }),
          h('span', { className: 'dcal-sidelabel' }, kind.label),
          // State is never colour-only: the closing minutes and completion get a
          // word too, which is what a colour-blind reader sees.
          stateOf === 'ending' ? h('span', { className: 'dcal-sidecap' }, '收尾了') : null,
          stateOf === 'done' ? h('span', { className: 'dcal-sidecap' }, '已做完') : null,
          h('span', { className: 'dcal-spacer' }),
          h('button', {
            type: 'button', className: 'dcal-sideicon', title: '在日程里打开', 'aria-label': '在日程里打开',
            onClick: () => onOpenPanel(focus.id),
          }, '↗')),
        h('div', { className: 'dcal-sidetime', 'data-state': stateOf }, bigNumber),
        h('div', { className: 'dcal-sidetimecap' },
          current === undefined ? '距开始' : isOver ? '已超时' : '距结束'),
        h('div', { className: 'dcal-sidetitle', title: focus.title }, focus.title),
        goal === null
          ? null
          : h('div', { className: 'dcal-sidegoal', title: `目标：${goal.title}` },
            h('i', { className: 'dcal-dot', style: { background: goal.color ?? 'var(--dsw-alias-brand-primary)' } }),
            h('em', null, goal.title)),
        h('div', { className: 'dcal-sidebar2' },
          h('i', { style: { width: `${current === undefined ? 0 : progress}%` } })),
        h('div', { className: 'dcal-sidemeta' },
          current === undefined
            ? `${span(minutes(focus.start) - nowMinutes)}后开始 · 共 ${total} 分钟`
            : `已过 ${Math.round(elapsed)} / ${total} 分钟 · ${Math.round(progress)}%`
              + (isOver ? ` · 超时 ${span(-remaining)}` : '')),
        h('div', { className: 'dcal-sideactions' },
          current === undefined ? null : h('button', {
            type: 'button', className: 'dcal-sidebtn', 'data-primary': focus.status === 'done' ? undefined : true,
            disabled: acting,
            // Completion here is deliberately the plain kind: the "what did you
            // learn" prompt belongs to the calendar, and skipping it silently
            // would either lose the review or nag from the sidebar. Failure is
            // reported instead of swallowed.
            onClick: async () => {
              setActing(true)
              setActionError('')
              try {
                await api.act(focus.status === 'done' ? 'reopen' : 'complete', { block_id: focus.id })
                await load()
              } catch (problem) {
                setActionError(String(problem?.message ?? problem).slice(0, 60))
              } finally {
                setActing(false)
              }
            },
          }, acting ? '…' : focus.status === 'done' ? '撤销完成' : '做完了'),
          h('button', {
            type: 'button', className: 'dcal-sidebtn', 'data-quiet': true,
            onClick: () => onOpenPanel(focus.id),
          }, '看这块')),
        actionError.length > 0 ? h('div', { className: 'dcal-sidehint' }, `操作失败：${actionError}`) : null))
    }


    /**
     * Capture first, file later. One input and Enter is the whole happy path; the
     * topic menu is only opened when the user decides where a thought belongs.
     * Notes are grouped by where they were filed, so the inbox stays the default
     * and a collection such as 人生哲理 is just a bucket that never becomes a goal.
     */
    function NotesPanel(props) {
      const {
        notes, goals, collections, busy, draft, setDraft,
        onAdd, onTopic, onDelete, onNewCollection, onToBacklog, today, total,
      } = props
      const [pickerFor, setPickerFor] = useState(null)
      const [newTitle, setNewTitle] = useState('')
      const submit = () => {
        const value = draft.trim()
        if (value.length === 0) return
        onAdd(value)
      }
      const timeOf = note => {
        const date = new Date(note.at)
        const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
        return note.day === today ? clock : `${note.day.slice(5)} ${clock}`
      }
      const groups = (() => {
        const map = new Map()
        map.set('inbox', { key: 'inbox', title: '收件箱', notes: [] })
        for (const goal of goals ?? []) map.set(`goal:${goal.id}`, { key: `goal:${goal.id}`, title: goal.title, notes: [] })
        for (const item of collections ?? []) {
          map.set(`collection:${item.id}`, { key: `collection:${item.id}`, title: item.title, notes: [] })
        }
        for (const note of notes ?? []) {
          const key = note.topic ? `${note.topic.kind}:${note.topic.id}` : 'inbox'
          const group = map.get(key) ?? map.get('inbox')
          group.notes.push(note)
        }
        return [...map.values()].filter(group => group.notes.length > 0)
      })()
      const picker = note => {
        const close = () => {
          setPickerFor(null)
          setNewTitle('')
        }
        return h('div', { className: 'dcal-topicmenu' },
          h('button', {
            type: 'button', className: 'dcal-topicopt', 'data-on': note.topic === null,
            onClick: () => { onTopic(note, null); close() },
          }, '收件箱', h('em', null, '不归类')),
          (goals ?? []).map(goal => h('button', {
            key: goal.id, type: 'button', className: 'dcal-topicopt',
            onClick: () => { onTopic(note, 'goal', goal.id); close() },
          },
          h('i', { className: 'dcal-dot', style: { background: goal.color ?? 'var(--dsw-alias-brand-primary)' } }),
          goal.title,
          h('em', null, '目标'))),
          (collections ?? []).map(item => h('button', {
            key: item.id, type: 'button', className: 'dcal-topicopt',
            onClick: () => { onTopic(note, 'collection', item.id); close() },
          }, item.title, h('em', null, '合集'))),
          h('div', { className: 'dcal-topicnew' },
            h('input', {
              className: 'dcal-input', value: newTitle, placeholder: '新建合集，比如「人生哲理」',
              'aria-label': '新合集名称',
              onChange: event => setNewTitle(event.target.value),
              onKeyDown: event => {
                if (event.key === 'Escape') close()
                if (event.key !== 'Enter') return
                const title = newTitle.trim()
                if (title.length === 0) return
                onNewCollection(note, title)
                close()
              },
            }),
            h('button', {
              type: 'button', className: 'dcal-btn', disabled: busy || newTitle.trim().length === 0,
              onClick: () => {
                const title = newTitle.trim()
                if (title.length === 0) return
                onNewCollection(note, title)
                close()
              },
            }, '新建')))
      }
      const noteRow = note => h('div', { key: note.id, className: 'dcal-noteitem' },
        h('div', { className: 'dcal-notemeta' }, timeOf(note)),
        h('div', { className: 'dcal-notetext' }, note.text),
        h('div', { className: 'dcal-noteactions' },
          h('button', {
            type: 'button',
            className: 'dcal-topicbtn',
            'data-filed': note.topic !== null,
            title: '归类：收件箱 / 目标 / 合集',
            onClick: () => setPickerFor(pickerFor === note.id ? null : note.id),
          }, note.topic === null ? '归到…' : note.topicTitle ?? '收件箱'),
          h('button', {
            type: 'button', className: 'dcal-topicbtn', title: '转成待办，稍后排到任意一天',
            disabled: busy,
            onClick: () => onToBacklog(note),
          }, '→ 待办'),
          h('button', {
            type: 'button', className: 'dcal-notedel', title: '删除（可撤销）', 'aria-label': '删除这条记录',
            disabled: busy,
            onClick: () => onDelete(note),
          }, '×')),
        pickerFor === note.id ? picker(note) : null)
      return h('div', { className: 'dcal-notes' },
        h('div', { className: 'dcal-cardhead' }, '记录',
          h('span', null, total > notes.length ? `最近 ${notes.length} / 共 ${total} 条` : `${notes.length} 条`)),
        h('div', { className: 'dcal-noteinput' },
          h('input', {
            className: 'dcal-input',
            value: draft,
            placeholder: '记一句，回车就存',
            'aria-label': '记一条',
            onChange: event => setDraft(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter') submit()
              if (event.key === 'Escape') setDraft('')
            },
          }),
          h('div', { className: 'dcal-actions' },
            h('span', { className: 'dcal-hint', style: { flex: 1 } }, '想到什么、学到什么，先记下来再归类'),
            h('button', {
              type: 'button', className: 'dcal-btn', 'data-primary': true,
              disabled: busy || draft.trim().length === 0,
              onClick: submit,
            }, '记下'))),
        (notes ?? []).length === 0
          ? h('div', { className: 'dcal-emptyblock' },
            '还没有记录。写进去就好，归类是以后的事。')
          : h('div', { className: 'dcal-notelist' },
            groups.map(group => h('div', { key: group.key, className: 'dcal-notegroup' },
              h('div', { className: 'dcal-notegrouptitle' },
                h('b', null, group.title),
                h('span', null, `${group.notes.length} 条`)),
              group.notes.map(noteRow)))))
    }

    function Drawer(props) {
      const {
        state, busy, closed, poolDraft, setPoolDraft, onPoolAdd, onPoolDelete, onPoolTake,
        onRoutineDelete, copied, onCopy, onClose, aim, onAimChange, onAimSave,
      } = props
      const [date, setDate] = useState(state.today)
      if (closed) return null
      return h(React.Fragment, null,
        h('div', { className: 'dcal-mask', onClick: onClose, 'aria-hidden': true }),
        h('div', { className: 'dcal-drawer', role: 'dialog', 'aria-label': '更多' },
          h('div', { className: 'dcal-drawerhead' },
            h('b', null, '更多'),
            h('span', { className: 'dcal-spacer' }),
            h('button', { type: 'button', className: 'dcal-iconbtn', onClick: onClose, 'aria-label': '关闭' }, '×')),
          h('div', { className: 'dcal-drawersec' },
            h('h5', null, '待办', h('span', null, `${state.pool.length} 件`)),
            h('div', { className: 'dcal-noteinput' },
              h('input', {
                className: 'dcal-input', value: poolDraft, placeholder: '想起一件事先扔这儿',
                'aria-label': '待办', onChange: event => setPoolDraft(event.target.value),
                onKeyDown: event => {
                  if (event.key === 'Enter' && poolDraft.trim().length > 0) onPoolAdd(poolDraft.trim())
                },
              }),
              h('div', { className: 'dcal-actions' },
                h('button', {
                  type: 'button', className: 'dcal-btn', disabled: busy || poolDraft.trim().length === 0,
                  onClick: () => onPoolAdd(poolDraft.trim()),
                }, '放入待办'))),
            state.pool.length === 0
              ? h('div', { className: 'dcal-drawerhint' }, '待办是空的。想做的先放这，别塞进今天。')
              : state.pool.map(item => h('div', { key: item.id, className: 'dcal-poolitem' },
                h('span', { title: item.title }, item.title),
                item.addedAt ? h('em', { className: 'dcal-hint' }, item.addedAt.slice(5, 10)) : null,
                h('input', {
                  className: 'dcal-input dcal-inputdate',
                  type: 'date',
                  value: date,
                  'aria-label': '排到哪天',
                  onChange: event => setDate(event.target.value),
                }),
                h('button', {
                  type: 'button', className: 'dcal-btn', disabled: busy || !/^\d{4}-\d{2}-\d{2}$/.test(date),
                  title: '排到这一天的第一个空块',
                  onClick: () => onPoolTake(item, date),
                }, '排到'),
                h('button', {
                  type: 'button', className: 'dcal-iconbtn', title: '从待办删除', disabled: busy,
                  onClick: () => onPoolDelete(item),
                }, '×')))),
          h('div', { className: 'dcal-drawersec' },
            h('h5', null, '长期规划 · 运动',
              h('span', null, state.body.deload ? `第 ${state.body.week} 周 · 减量` : `第 ${state.body.week} 周`)),
            h('div', { className: 'dcal-drawerhint' }, '每天一件，按周累计；第 4 周减量。'),
            h('div', { className: 'dcal-aimedit' },
              h('input', {
                className: 'dcal-input',
                value: aim,
                placeholder: '长期想做到什么？比如「能连续跑 5 公里」',
                'aria-label': '长期运动目标',
                onChange: event => onAimChange(event.target.value),
                onKeyDown: event => {
                  if (event.key === 'Enter') onAimSave(aim.trim())
                },
              }),
              h('button', {
                type: 'button', className: 'dcal-btn', disabled: busy,
                onClick: () => onAimSave(aim.trim()),
              }, '保存')),
            (state.body.weekPlan ?? []).map(item => h('div', {
              key: item.day,
              className: 'dcal-weekrow',
              'data-today': item.today === true,
              'data-done': item.done === true,
            },
            h('span', null, `${item.day.slice(5)}${item.today ? ' 今天' : ''}`),
            h('span', { title: item.title }, item.title),
            h('span', null, `${item.done ? '✓ ' : ''}${item.place} · ${item.minutes} 分钟`)))),
          h('div', { className: 'dcal-drawersec' },
            h('h5', null, '固定锚点', h('span', null, `${state.routines.length} 个`)),
            state.routines.length === 0
              ? h('div', { className: 'dcal-drawerhint' }, '点开任意一块，选「设为每日固定」，它就会每天出现在同一个槽。')
              : state.routines.map(routine => h('div', { key: routine.id, className: 'dcal-routineitem' },
                h('span', null, routine.title),
                h('span', { className: 'dcal-hint' },
                  `${PERIOD_LABEL.get(routine.period) ?? routine.period} 第 ${routine.slot + 1} 块`),
                h('button', {
                  type: 'button', className: 'dcal-iconbtn', title: '取消固定', disabled: busy,
                  onClick: () => onRoutineDelete(routine),
                }, '×')))),
          h('div', { className: 'dcal-drawersec' },
            h('h5', null, 'AI'),
            h('div', { className: 'dcal-drawerhint' },
              '把这段话粘到对话里，AI 只会往空块里排，不会动你排好的块。'),
            h('button', { type: 'button', className: 'dcal-btn', onClick: onCopy },
              copied ? '已复制 ✓' : '复制 AI 指令')),
          h('div', { className: 'dcal-drawersec' },
            h('h5', null, '数据'),
            h('div', { className: 'dcal-drawerhint' },
              '保存在 ~/.dsh/calendar/calendar.json（普通 JSON，可备份）。'))))
    }

    function GoalForm(props) {
      const { busy, onCancel, onSubmit, groups, defaultGroup } = props
      const [title, setTitle] = useState('')
      const [kind, setKind] = useState('practice')
      const [rounds, setRounds] = useState('')
      // Filing is optional on purpose: a goal may stay loose on the page, so
      // "未分类" is a real choice here, not a placeholder to be corrected later.
      const [groupId, setGroupId] = useState(defaultGroup ?? '')
      const total = Number(rounds)
      const planned = kind === 'work' && Number.isInteger(total) && total >= 2 && total <= 99
      const submit = () => {
        const value = title.trim()
        if (value.length === 0) return
        onSubmit({
          title: value,
          goal_kind: kind,
          ...(planned ? { rounds: total } : {}),
          ...(groupId.length > 0 ? { group_id: groupId } : {}),
        })
      }
      return h('div', { className: 'dcal-goalform' },
        h('input', {
          className: 'dcal-input',
          autoFocus: true,
          value: title,
          placeholder: '比如「练钢琴」或「把解析器做完」',
          'aria-label': '目标名称',
          onChange: event => setTitle(event.target.value),
          onKeyDown: event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              onCancel()
              return
            }
            if (event.key !== 'Enter') return
            submit()
          },
        }),
        h('div', { className: 'dcal-kinds' },
          h('button', {
            type: 'button', className: 'dcal-kindbtn', 'data-on': kind === 'practice',
            onClick: () => setKind('practice'),
          }, '练习 · 一直做'),
          h('button', {
            type: 'button', className: 'dcal-kindbtn', 'data-on': kind === 'work',
            onClick: () => setKind('work'),
          }, '工作 · 有终点')),
        kind === 'work'
          ? h('input', {
            className: 'dcal-input', type: 'number', min: 2, max: 99, value: rounds,
            placeholder: '计划几轮？可留空', 'aria-label': '计划轮数',
            onChange: event => setRounds(event.target.value),
          })
          : null,
        h('select', {
          className: 'dcal-select', value: groupId, 'aria-label': '归到哪个分类',
          title: '不选就留在页面上，之后也能拖进任何一个盒子',
          onChange: event => setGroupId(event.target.value),
        },
        h('option', { value: '' }, '未分类（放在页面上）'),
        (groups ?? []).map(group => h('option', { key: group.id, value: group.id },
          `${group.icon ? `${group.icon} ` : ''}${group.title}`))),
        h('div', { className: 'dcal-goalactions' },
          h('button', {
            type: 'button', className: 'dcal-btn', 'data-primary': true,
            disabled: busy || title.trim().length === 0, onClick: submit,
          }, '添加'),
          h('button', { type: 'button', className: 'dcal-btn', onClick: onCancel }, '取消')),
        h('div', { className: 'dcal-hint' },
          kind === 'work'
            ? '按「轮」推进：一轮的活干完了你点一下，它才记成一轮结束。'
            : '不设终点，只看它有没有在发生。'))
    }

    /**
     * Scheduling a goal used to mean opening the day, adding a block, then tagging
     * it. The card can place the goal straight into today's or tomorrow's free
     * slot, with the goal already attached.
     */
    function GoalScheduler(props) {
      const { goal, state, busy, onCancel, onSchedule, onLoadDay } = props
      const [day, setDay] = useState(state.today)
      const [title, setTitle] = useState(goal.title)
      const [pending, setPending] = useState('')
      const [error, setError] = useState('')
      const [loadedDays, setLoadedDays] = useState({})
      const [loading, setLoading] = useState(false)
      const [loadFailed, setLoadFailed] = useState(false)
      const tomorrow = shift(state.today, 1)
      // A day may come from the panel's loaded range, or from an on-demand read
      // when the user picks a date weeks away.
      const entry = state.days[day] ?? loadedDays[day]
      const free = entry?.free ?? []
      const windows = state.windows ?? WINDOWS
      const slotLabel = key => {
        const [period] = key.split(':')
        const [from, to] = windows[key] ?? ['09:00', '10:00']
        return `${PERIOD_LABEL.get(period) ?? period} ${from}–${to}`
      }
      const readDay = async value => {
        if (typeof onLoadDay !== 'function') return false
        setLoading(true)
        try {
          const loaded = await onLoadDay(value)
          if (loaded === null || loaded === undefined) {
            setLoadFailed(true)
            setError('读这一天的空位失败，点「重试」再试一次。')
            return false
          }
          setLoadedDays(previous => ({ ...previous, [value]: loaded }))
          setLoadFailed(false)
          return true
        } catch {
          setLoadFailed(true)
          setError('读这一天的空位失败，点「重试」再试一次。')
          return false
        } finally {
          setLoading(false)
        }
      }
      const pickDay = async value => {
        if (value.length === 0 || value === day) return
        setDay(value)
        setError('')
        setLoadFailed(false)
        if (state.days[value] !== undefined || loadedDays[value] !== undefined) return
        await readDay(value)
      }
      const place = async key => {
        const value = title.trim()
        if (value.length === 0 || busy || pending.length > 0) return
        setError('')
        setPending(key)
        const [period, slot] = key.split(':')
        const placed = await onSchedule(goal, {
          date: day, period, slot: Number(slot), title: value,
        })
        setPending('')
        if (placed !== false) onCancel()
        else {
          // The slot may have been taken by another tab or by the agent since it
          // was read; refresh this day's slots so the list is not stale.
          setError('这个时段刚被占了，空位已更新，换一个再试。')
          if (state.days[day] === undefined) {
            setLoadedDays(previous => {
              const copy = { ...previous }
              delete copy[day]
              return copy
            })
            await readDay(day)
          }
        }
      }
      return h('div', { className: 'dcal-scheduler' },
        h('div', { className: 'dcal-schedulerhead' },
          h('span', { title: goal.title }, `把「${goal.title}」排进日程`),
          h('span', { className: 'dcal-spacer' }),
          h('button', {
            type: 'button', className: 'dcal-iconbtn', title: '收起', 'aria-label': '收起排程',
            onClick: onCancel,
          }, '×')),
        h('div', { className: 'dcal-schedulerrow' },
          h('input', {
            className: 'dcal-input', style: { flex: 1, minWidth: 150 }, value: title,
            placeholder: '这一块做什么？默认用目标名', 'aria-label': '排进程的标题',
            onChange: event => setTitle(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                onCancel()
              }
            },
          })),
        h('div', { className: 'dcal-schedulerrow' },
          h('label', { className: 'dcal-field', style: { flex: 1, minWidth: 160 } },
            h('span', null, '排到哪天'),
            h('input', {
              className: 'dcal-input', type: 'date', min: state.today, value: day,
              'aria-label': '排到哪天',
              onChange: event => pickDay(event.target.value),
            })),
          h('div', { className: 'dcal-kinds' },
            [state.today, tomorrow, shift(state.today, 7)].map(value => h('button', {
              key: value, type: 'button', className: 'dcal-kindbtn', 'data-on': day === value,
              onClick: () => pickDay(value),
            }, value === state.today ? '今天' : value === tomorrow ? '明天' : '下周同天')))),
        loading
          ? h('div', { className: 'dcal-hint' }, `正在读 ${dayLabel(day)} 的空位…`)
          : loadFailed || entry === undefined
            ? h('div', { className: 'dcal-actions' },
              h('span', { className: 'dcal-hint' }, '这一天的空位没读进来。'),
              h('button', {
                type: 'button', className: 'dcal-btn', 'aria-label': '重试读取空位',
                onClick: () => readDay(day),
              }, '重试'))
            : free.length === 0
              ? h('div', { className: 'dcal-hint' },
                `${dayLabel(day)} 6 块都排满了，换一天，或去日历里挪出一块。`)
              : h('div', { className: 'dcal-kinds' },
                free.map(key => h('button', {
                  key,
                  type: 'button',
                  className: 'dcal-slotbtn',
                  disabled: busy || pending.length > 0,
                  onClick: () => place(key),
                }, pending === key ? '排入中…' : slotLabel(key)))),
        error.length > 0 && !loadFailed
          ? h('div', { className: 'dcal-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, error)
          : null,
        h('div', { className: 'dcal-hint' },
          '选一个空块：标题就用这个，目标自动挂上；可以选任意一天，包括几周以后。'))
    }

    /**
     * A small popover menu. The header has to stay quiet — the goals tab already
     * had one button too many — so every secondary action hangs off one of these
     * instead of sitting in the toolbar.
     */
    function PopMenu(props) {
      const { label, title, items, busy, className, primary } = props
      const [open, setOpen] = useState(false)
      const close = () => setOpen(false)
      return h('div', {
        className: `dcal-menu ${className ?? ''}`,
        'data-pop': open ? 'true' : 'false',
        // The box header is draggable so the shelf can be reordered. Without
        // this, pressing the menu would start dragging the whole box instead:
        // claiming the drag and cancelling it keeps the menu clickable.
        draggable: true,
        onDragStart: event => {
          event.preventDefault()
          event.stopPropagation()
        },
      },
        h('button', {
          type: 'button',
          className: primary ? 'dcal-btn' : 'dcal-iconbtn',
          'data-primary': primary ? 'true' : undefined,
          title: title ?? label,
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': title ?? label,
          disabled: busy,
          onClick: event => {
            // The box header toggles on click; a menu must not also collapse it.
            event.stopPropagation()
            setOpen(value => !value)
          },
        }, label),
        open
          ? h(React.Fragment, null,
            // One dismiss layer. It must swallow the click: the menu lives inside
            // the box header, whose own handler toggles the box, and closing a
            // menu should never fold the box (and so never write `collapsed`).
            h('div', {
              className: 'dcal-mask',
              style: { background: 'transparent', zIndex: 5 },
              onClick: event => {
                event.stopPropagation()
                close()
              },
              'aria-hidden': true,
            }),
            h('div', { className: 'dcal-menulist', role: 'menu' },
              items.map(item => h('button', {
                key: item.key ?? item.label,
                type: 'button',
                className: 'dcal-menuitem',
                role: 'menuitem',
                'data-danger': item.danger === true ? 'true' : 'false',
                disabled: busy || item.disabled === true,
                title: item.hint ?? undefined,
                onClick: event => {
                  event.stopPropagation()
                  close()
                  item.onSelect()
                },
              }, item.label))))
          : null)
    }

    /**
     * The collapsed form of a goal box: one row that still answers "is this box
     * alive" — count, recent activity, and a merged mini heat — so folding a box
     * costs no information about whether it is being worked on.
     */
    function GoalBoxHead(props) {
      const {
        group, goals, open, over, onToggle, onDrop, onDragOver, onDragLeave, onDragStart, statsFor, gridDays, menu,
      } = props
      const active = goals.filter(goal => (statsFor(goal).weekCount ?? 0) > 0).length
      const totalBlocks = goals.reduce((sum, goal) => sum + statsFor(goal).total, 0)
      // One bar per day, as tall as that day's busiest goal inside the box.
      const perDay = new Map()
      for (const goal of goals) {
        for (const [day, count] of statsFor(goal).counted) {
          perDay.set(day, Math.max(perDay.get(day) ?? 0, count))
        }
      }
      const peak = Math.max(1, ...[...perDay.values()])
      const hasWork = goals.some(goal => (goal.kind ?? 'practice') === 'work' && goal.done !== true)
      // One merged bar chart, so it takes the brand colour rather than borrowing
      // one card's colour: the box is not any single goal's colour.
      const heatColor = 'var(--dsw-alias-brand-primary)'
      return h('div', {
        className: 'dcal-boxhead',
        role: 'button',
        tabIndex: 0,
        draggable: true,
        'aria-expanded': open ? 'true' : 'false',
        'aria-label': `${group.title}，${goals.length} 个目标，${open ? '展开' : '折叠'}`,
        onClick: onToggle,
        onKeyDown: event => {
          // Keys pressed inside the header's own controls (the ⋯ menu) belong to
          // them. Preventing default here would kill their activation entirely.
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onToggle()
          }
        },
        onDragStart: event => onDragStart(event, group),
        onDrop,
        onDragOver: event => onDragOver(event, `box:${group.id}`),
        onDragLeave,
        'data-over': over === true ? 'true' : 'false',
      },
      h('span', { className: 'dcal-boxchev', 'aria-hidden': true }, '▶'),
      h('span', { className: 'dcal-boxicon', 'aria-hidden': true }, group.icon || '▣'),
      h('span', { className: 'dcal-boxname', title: group.title }, group.title),
      h('span', { className: 'dcal-boxcount' }, `${goals.length} 个目标`),
      hasWork ? h('span', { className: 'dcal-boxpin', title: '盒内有正在进行的工作' }, '进行中') : null,
      h('div', { className: 'dcal-boxsum' },
        h('span', null, '近 7 天活跃 ', h('b', null, String(active))),
        h('span', null, '累计 ', h('b', null, String(totalBlocks)), ' 块'),
        goals.length > 0
          ? h('div', { className: 'dcal-boxheat', title: '这个盒子里最近每天最多做了几次' },
            gridDays.slice(-28).map(day => {
              const count = perDay.get(day) ?? 0
              return h('i', {
                key: day,
                title: count === 0 ? `${day} · 没做` : `${day} · ${count} 次`,
                style: count === 0
                  ? undefined
                  : { background: heatColor, opacity: count / peak, height: `${3 + (count / peak) * 11}px` },
              })
            }))
          : null),
      h('div', { className: 'dcal-boxops' },
        menu ?? null))
    }


    /**
     * Create or rename a box. Both are the same one-line form with an optional
     * glyph, because a box is a label, not a document.
     */
    function BoxForm(props) {
      const { busy, mode, initial, initialIcon, focusIcon, onCancel, onSubmit } = props
      const [title, setTitle] = useState(initial ?? '')
      const [icon, setIcon] = useState(initialIcon ?? '')
      const blank = title.trim().length === 0
      const submit = () => {
        if (blank) return
        onSubmit({ title: title.trim(), icon_text: icon.trim() })
      }
      return h('div', { className: 'dcal-goalform' },
        h('div', { className: 'dcal-actions' },
          h('input', {
            className: 'dcal-input', style: { width: 46, flex: 'none', textAlign: 'center' },
            value: icon, placeholder: '📚', maxLength: 4, 'aria-label': mode === 'create' ? '盒子图标' : '盒子图标',
            autoFocus: focusIcon === true,
            onChange: event => setIcon(event.target.value),
          }),
          h('input', {
            className: 'dcal-input', style: { flex: 1, minWidth: 120 },
            autoFocus: focusIcon !== true,
            value: title,
            placeholder: mode === 'create' ? '分类盒名字，比如「读书阅读」' : '盒子名字',
            'aria-label': mode === 'create' ? '分类盒名称' : '盒子名称',
            onChange: event => setTitle(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                onCancel()
                return
              }
              if (event.key === 'Enter') submit()
            },
          })),
        h('div', { className: 'dcal-goalactions' },
          h('button', {
            type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy || blank, onClick: submit,
          }, mode === 'create' ? '建这个盒' : '保存'),
          h('button', { type: 'button', className: 'dcal-btn', onClick: onCancel }, '取消')),
        h('div', { className: 'dcal-hint' },
          mode === 'create'
            ? '盒子装练习也装工作；一个目标只属于一个盒子，不放盒子的目标就留在页面上。'
            : '改名不影响盒里的目标。'))
    }


    /**
     * A markdown field: rendered while you read it, raw while you edit it.
     *
     * That one rule is what makes the notebook work at both scales. A one-line
     * note costs one click and one line; a dozen bullets with a heading stay
     * scannable at rest instead of turning into a wall of `##` and `-`. Clicking
     * the rendered text returns to the textarea with the exact original string,
     * so rendering never becomes a lossy round trip.
     */
    function MarkdownField(props) {
      const {
        value, ariaLabel, placeholder, minRows, editing, onBegin, onChange, onCommit, busy, header,
      } = props
      const text = value ?? ''
      if (editing) {
        return h('div', { className: 'dcal-note2edit' },
          h('textarea', {
            className: 'dcal-notearea',
            value: text,
            autoFocus: true,
            rows: minRows ?? 5,
            placeholder: placeholder ?? '',
            'aria-label': ariaLabel,
            onChange: event => onChange(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                onCommit(true)
                return
              }
              // Ctrl/Cmd+Enter saves a long note without leaving the keyboard.
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                onCommit(false)
              }
            },
          }),
          h('div', { className: 'dcal-actions' },
            h('button', {
              type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy,
              'aria-label': header === undefined ? '保存' : `保存${header}`,
              onClick: () => onCommit(false),
            }, '保存'),
            h('span', { className: 'dcal-hint', style: { flex: 1 } }, 'Markdown：标题、列表、加粗、代码都能用'),
            h('button', {
              type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy,
              'aria-label': '取消这次编辑',
              onClick: () => onCommit(true),
            }, '取消')))
      }
      if (text.trim().length === 0) {
        return h('div', {
          className: 'dcal-note2empty',
          role: 'button',
          tabIndex: 0,
          'aria-label': `${ariaLabel}（还没写，点一下开始）`,
          onClick: () => onBegin(),
          onKeyDown: event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onBegin()
            }
          },
        }, placeholder ?? '点一下开始写')
      }
      return h('div', {
        className: 'dcal-note2body',
        role: 'button',
        tabIndex: 0,
        title: '点一下改',
        'aria-label': `${ariaLabel}，点一下编辑`,
        onClick: event => {
          // A rendered link is its own control; following it must not also open
          // the editor underneath. `event` may be absent when a test drives the
          // handler directly, so read it defensively.
          if (event && event.target && event.target !== event.currentTarget) return
          onBegin()
        },
        onKeyDown: event => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onBegin()
          }
        },
      }, h('div', { className: 'dcal-md' }, renderMarkdown(text)))
    }

    /**
     * A goal's own page — now a notebook rather than three fixed boxes.
     *
     * The user's complaint was concrete: "I have a progress, a blocker, and an
     * idea; the idea is neither, and after ten ideas I want them all still there,
     * separate." So the page is four labelled sections with four different
     * promises, and each one is written in the shape that suits it:
     *
     *   进度  — one current state, overwritten. Answers "where am I".
     *   卡点  — one current state, overwritten. Answers "what is in the way".
     *   点子  — many, hand-ordered, each independently used up. Answers "what
     *           could I do", which never collapses to one value.
     *   时间线 — dated, append-only. Answers "how did I get here".
     *
     * Every section is markdown, and every section is click-to-edit: the page
     * carries no permanent textareas, so a page with ten ideas still reads like a
     * document instead of a form.
     *
     * Two rules it inherits from the rest of the panel:
     * - A line typed but not saved must not vanish when the drawer closes. That
     *   is the same promise the block editor keeps for its pending record.
     * - Every confirmation and every failure shows up INSIDE the drawer: the
     *   page-level notice renders under this drawer's mask, so a failed save
     *   reported there would look like nothing happened at all.
     */
    function GoalNotebook(props) {
      const {
        goal, busy, today, onClose, onSnapshot, onEntryAdd, onEntryEdit, onEntryDelete, onEntryRestore,
        onIdeaAdd, onIdeaEdit, onIdeaDelete, notes,
      } = props
      const [progress, setProgress] = useState(goal.progress ?? '')
      const [blockers, setBlockers] = useState(goal.blockers ?? '')
      const [editingField, setEditingField] = useState(null)
      const [savingField, setSavingField] = useState(null)
      const [draft, setDraft] = useState('')
      const [kind, setKind] = useState('progress')
      // A blocker written into the timeline is usually also the new "current
      // blocker"; keeping both in sync is one checkbox instead of two places to
      // remember, and it can be turned off.
      const [syncBlocker, setSyncBlocker] = useState(true)
      const [editingEntry, setEditingEntry] = useState(null)
      const [entryDraft, setEntryDraft] = useState('')
      const [entryKind, setEntryKind] = useState('progress')
      const [ideaDraft, setIdeaDraft] = useState('')
      const [composing, setComposing] = useState(props.startComposing === true)
      // "记一个点子" opens the notebook with the composer already focused. This is
      // driven by an effect rather than only the initial state: the drawer is keyed
      // by goal, so re-opening the same goal would otherwise reuse the old state.
      const startedComposing = useRef(props.startComposing === true)
      useEffect(() => {
        if (props.startComposing === true && startedComposing.current !== true) {
          startedComposing.current = true
          setComposing(true)
        }
      }, [props.startComposing])
      const [editingIdea, setEditingIdea] = useState(null)
      const [ideaEditDraft, setIdeaEditDraft] = useState('')
      const [showUsed, setShowUsed] = useState(false)
      const [overIdea, setOverIdea] = useState(null)
      const [status, setStatus] = useState(null)
      const [closing, setClosing] = useState(false)
      const log = Array.isArray(goal.progressLog) ? goal.progressLog : []
      const ideas = Array.isArray(goal.ideas) ? goal.ideas : []
      const live = ideas.filter(idea => idea.done !== true)
      const used = ideas.filter(idea => idea.done === true)
      const changed = progress.trim() !== (goal.progress ?? '') || blockers.trim() !== (goal.blockers ?? '')
      // The panel polls every few seconds, so a snapshot saved elsewhere (another
      // tab, or the agent) has to land here too — but never on top of a line the
      // user is halfway through writing.
      const stored = useRef({ progress: goal.progress ?? '', blockers: goal.blockers ?? '' })
      useEffect(() => {
        const next = { progress: goal.progress ?? '', blockers: goal.blockers ?? '' }
        const previous = stored.current
        setProgress(current => (current === previous.progress ? next.progress : current))
        setBlockers(current => (current === previous.blockers ? next.blockers : current))
        stored.current = next
      }, [goal.progress, goal.blockers])
      const stamp = at => {
        const date = new Date(at)
        if (Number.isNaN(date.getTime())) return ''
        const two = value => String(value).padStart(2, '0')
        const clock = `${two(date.getHours())}:${two(date.getMinutes())}`
        const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
        return day === today ? clock : `${Number(day.slice(5, 7))}/${Number(day.slice(8))} ${clock}`
      }
      const ok = (text, undo) => setStatus({ text, error: false, undo: undo ?? null })
      const fail = text => setStatus({ text, error: true, undo: null })
      /**
       * Every write reports two things: did it land, and — if not — why. `act`
       * already knows the reason; reducing it to a bare boolean here is what made
       * the old page say "再点一次" for a byte-limit rejection or a bad id.
       */
      const outcome = result => {
        if (result === false) return { ok: false, reason: '' }
        if (result !== null && typeof result === 'object') {
          return { ok: result.ok !== false, reason: typeof result.error === 'string' ? result.error : '' }
        }
        return { ok: result !== false, reason: '' }
      }
      const failWith = (lead, reason) => fail(reason.length > 0 ? `${lead}：${reason}` : lead)
      // `true`  = saved;  false = failed;  'skipped' = nothing to do right now.
      // The third value matters on close: a save that never ran must not look like
      // one that succeeded, or a half-written snapshot would be dropped silently.
      const saveSnapshot = async silent => {
        if (!changed) return 'skipped'
        if (busy || savingField !== null) return false
        setSavingField('snapshot')
        try {
          const { ok: worked, reason } = outcome(await onSnapshot({
            goal_id: goal.id, progress: progress.trim(), blockers: blockers.trim(),
          }))
          if (!silent) {
            if (worked) ok('现状已保存（覆盖了上一次）')
            else failWith('现状没存上，再点一次「保存现状」', reason)
          }
          return worked
        } catch (problem) {
          if (!silent) fail(`现状没存上：${String(problem?.message ?? problem)}`)
          return false
        } finally {
          setSavingField(null)
        }
      }
      const addEntry = async () => {
        const body = draft.trim()
        if (body.length === 0) return 'skipped'
        if (busy) return false
        const { ok: added, reason } = outcome(await onEntryAdd({
          goal_id: goal.id,
          text: body,
          entry_kind: kind,
          ...(kind === 'blocker' && syncBlocker ? { set_blocker: true } : {}),
        }))
        if (!added) {
          failWith('这条没记上，再点一次「记下」', reason)
          return false
        }
        setDraft('')
        ok(kind === 'blocker' && syncBlocker ? '记进时间线了，当前卡点也换了' : '记进时间线了')
        return true
      }
      const beginEntryEdit = entry => {
        setEditingEntry(entry.id)
        setEntryDraft(entry.text)
        setEntryKind(entry.kind ?? 'progress')
      }
      const cancelEntryEdit = () => {
        setEditingEntry(null)
        setEntryDraft('')
      }
      const commitEntryEdit = async () => {
        const body = entryDraft.trim()
        if (editingEntry === null || body.length === 0) return 'skipped'
        if (busy) return false
        // The previous wording rides along with the confirmation, so undoing a
        // wrong edit needs no second read from the goal.
        const current = log.find(entry => entry.id === editingEntry) ?? null
        const { ok: saved, reason } = outcome(await onEntryEdit({
          goal_id: goal.id, entry_id: editingEntry, text: body, entry_kind: entryKind,
        }))
        if (!saved) {
          failWith('这条没改上，再点一次「保存」', reason)
          return false
        }
        cancelEntryEdit()
        ok('这条已修改', current === null ? null : {
          action: 'goal_progress_edit',
          payload: {
            goal_id: goal.id,
            entry_id: current.id,
            text: current.text,
            entry_kind: current.kind ?? 'progress',
          },
          message: '已恢复原来的写法',
        })
        return true
      }
      const removeEntry = async entry => {
        const { ok: removed, reason } = outcome(await onEntryDelete({ goal_id: goal.id, entry_id: entry.id }))
        if (!removed) {
          failWith('这条没删掉，再点一次', reason)
          return false
        }
        // Restoring carries the original `at`, so the entry returns to its place
        // in the timeline instead of jumping to the end.
        ok('已删除这条', {
          action: 'goal_progress',
          payload: { goal_id: goal.id, text: entry.text, entry_kind: entry.kind, at: entry.at },
          message: '已恢复这条',
        })
        return true
      }
      const addIdea = async () => {
        const body = ideaDraft.trim()
        if (body.length === 0) return 'skipped'
        if (busy) return false
        const { ok: added, reason } = outcome(await onIdeaAdd({ goal_id: goal.id, text: body }))
        if (!added) {
          failWith('这个点子没存上，再点一次「存下」', reason)
          return false
        }
        setIdeaDraft('')
        setComposing(false)
        ok('点子存下了，置顶')
        return true
      }
      const commitIdeaEdit = async (idea, silent) => {
        const body = ideaEditDraft.trim()
        if (body.length === 0) {
          fail('点子不能是空的；想删就点 ×')
          return false
        }
        if (body === idea.text) {
          setEditingIdea(null)
          return 'skipped'
        }
        const { ok: saved, reason } = outcome(await onIdeaEdit({ goal_id: goal.id, idea_id: idea.id, text: body }))
        if (!saved) {
          failWith('这个点子没改上，再试一次', reason)
          return false
        }
        setEditingIdea(null)
        if (silent !== true) {
          ok('点子改好了', {
            action: 'goal_idea_edit',
            payload: { goal_id: goal.id, idea_id: idea.id, text: idea.text },
            message: '已恢复原来的点子',
          })
        }
        return true
      }
      const toggleIdea = async idea => {
        const next = idea.done !== true
        const { ok: saved, reason } = outcome(await onIdeaEdit({ goal_id: goal.id, idea_id: idea.id, done: next }))
        if (!saved) {
          failWith('没改上，再点一次', reason)
          return false
        }
        if (next) setShowUsed(false)
        ok(next ? '标成已用掉了，收进下面' : '放回点子里了', {
          action: 'goal_idea_edit',
          payload: { goal_id: goal.id, idea_id: idea.id, done: idea.done === true },
          message: '已改回去',
        })
        return true
      }
      const removeIdea = async idea => {
        const { ok: removed, reason } = outcome(await onIdeaDelete({ goal_id: goal.id, idea_id: idea.id }))
        if (!removed) {
          failWith('这个点子没删掉，再点一次', reason)
          return false
        }
        ok('已删掉这个点子', {
          action: 'goal_idea',
          payload: { goal_id: goal.id, text: idea.text, done: idea.done, order: idea.order, at: idea.at },
          message: '已恢复这个点子',
        })
        return true
      }
      /**
       * Reordering a shelf is a drag, and a drag needs writing: the dropped idea
       * takes the midpoint between its two new neighbours, which survives the
       * server's order sort without renumbering the whole shelf.
       */
      const writeOrder = async (ideaId, next) => {
        const { ok: moved, reason } = outcome(await onIdeaEdit({ goal_id: goal.id, idea_id: ideaId, order: next }))
        if (!moved) failWith('换个位置没存上，再试一次', reason)
        return moved
      }
      /**
       * Keyboard/touch reordering, mirroring the drag: the idea lands between the
       * two rows it is moving past. `live` is already in shelf order, so moving up
       * one place means "between live[i-2] and live[i-1]", and moving down one
       * place means "between live[i+1] and live[i+2]". A drag is the fast path, but
       * a shelf that can only be reordered with a mouse is half unusable.
       */
      const shiftIdea = async (index, delta) => {
        const target = index + delta
        if (target < 0 || target >= live.length) return
        // The neighbour being crossed, and the one beyond it (or an extrapolated
        // edge, so the first/last move still works at the ends of the shelf).
        const crossed = live[target].order
        const beyond = delta < 0
          ? (target - 1 >= 0 ? live[target - 1].order : crossed - 2)
          : (target + 1 < live.length ? live[target + 1].order : crossed + 2)
        const low = Math.min(crossed, beyond)
        const high = Math.max(crossed, beyond)
        await writeOrder(live[index].id, (low + high) / 2)
      }
      const dropIdea = async (event, target) => {
        event.preventDefault()
        event.stopPropagation()
        setOverIdea(null)
        let dragged = null
        try {
          dragged = JSON.parse(event.dataTransfer.getData('text/plain'))
        } catch {
          return
        }
        if (dragged?.kind !== 'idea' || dragged.id === target.id) return
        const list = live
        const from = list.findIndex(idea => idea.id === dragged.id)
        const to = list.findIndex(idea => idea.id === target.id)
        if (from < 0 || to < 0) return
        const before = to > 0 ? list[to - 1].order : list[to].order - 2
        const after = list[to].order
        const next = (before + after) / 2
        await writeOrder(dragged.id, next)
      }
      const undo = async () => {
        const step = status?.undo
        if (step === null || step === undefined) return
        setStatus(null)
        const done = await onEntryRestore(step)
        if (done === false) fail('没撤销成功，再试一次')
        else ok(step.message ?? '已恢复')
      }
      /**
       * Closing must not cost the user what they typed — and must not pretend it
       * saved something it did not. So every pending surface is committed first,
       * and a failure keeps the drawer open with the text still in it.
       *
       * The surfaces are: an open idea editor, the idea composer, a half-typed
       * timeline line, an open timeline edit, and the two snapshots.
       */
      const close = async () => {
        if (closing) return
        setClosing(true)
        try {
          if (editingIdea !== null) {
            const idea = ideas.find(item => item.id === editingIdea)
            if (idea !== undefined && ideaEditDraft.trim().length > 0 && ideaEditDraft !== idea.text) {
              if ((await commitIdeaEdit(idea, true)) === false) return
            } else {
              setEditingIdea(null)
            }
          }
          if (composing && ideaDraft.trim().length > 0) {
            if ((await addIdea()) === false) return
          }
          if (editingEntry !== null && entryDraft.trim().length > 0) {
            if ((await commitEntryEdit()) === false) return
          }
          if (draft.trim().length > 0) {
            if ((await addEntry()) === false) return
          }
          if ((await saveSnapshot(true)) === false) return
          onClose()
        } finally {
          setClosing(false)
        }
      }      // A date-only marker: the page should not read as a form with three ways to
      // type the same thing.
      const kinds = [['progress', '进展'], ['blocker', '卡点']]
      const kindLabel = value => ({
        progress: '进展', blocker: '卡点', note: '笔记',
      })[value] ?? '进展'
      const fieldLabel = { progress: '当前进度', blockers: '当前卡点' }
      const beginField = which => {
        if (busy) return
        setEditingField(which)
      }
      const commitField = async (which, cancel) => {
        if (cancel) {
          // 取消 means "forget what I was typing", so the field goes back to the
          // stored value before closing — otherwise the word is a lie.
          if (which === 'progress') setProgress(goal.progress ?? '')
          else setBlockers(goal.blockers ?? '')
          setEditingField(null)
          return
        }
        // A snapshot is only ever written whole, so saving from the field and
        // saving from the button are the same call; the difference is that the
        // field closes afterwards.
        const saved = await saveSnapshot(false)
        if (saved !== false) setEditingField(null)
      }
      const snapshotField = which => {
        const value = which === 'progress' ? progress : blockers
        const set = which === 'progress' ? setProgress : setBlockers
        const tone = which === 'progress' ? 'progress' : 'blocker'
        return h('div', {
          className: 'dcal-note2',
          'data-tone': tone,
          'data-blocked': which === 'blockers' && value.trim().length > 0 ? 'true' : 'false',
        },
        h('div', { className: 'dcal-note2head' },
          h('b', null, fieldLabel[which]),
          which === 'progress'
            ? h('span', null, goal.progressUpdatedAt ? `保存于 ${stamp(goal.progressUpdatedAt)}` : '还没写')
            : h('span', null, value.trim().length > 0 ? '有东西挡着' : '没写')),
        h(MarkdownField, {
          value,
          ariaLabel: fieldLabel[which],
          placeholder: which === 'progress'
            ? '做到哪一步了？可以写一段，也可以用 markdown 列清单'
            : '卡在哪？没有就留空',
          minRows: 4,
          editing: editingField === which,
          busy: busy || savingField === 'snapshot',
          header: fieldLabel[which],
          onBegin: () => beginField(which),
          onChange: set,
          onCommit: cancel => commitField(which, cancel),
        }))
      }
      const beginIdeaEdit = idea => {
        setEditingIdea(idea.id)
        setIdeaEditDraft(idea.text)
      }
      const ideaRow = (idea, index) => (editingIdea === idea.id
        ? h('div', { key: idea.id, className: 'dcal-idea', 'data-done': idea.done === true ? 'true' : 'false' },
          h('div', { className: 'dcal-ideaedit' },
            h('textarea', {
              className: 'dcal-notearea',
              'data-compact': 'true',
              value: ideaEditDraft,
              rows: 3,
              autoFocus: true,
              'aria-label': '改这个点子',
              onChange: event => setIdeaEditDraft(event.target.value),
              onKeyDown: event => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setEditingIdea(null)
                  return
                }
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  commitIdeaEdit(idea)
                }
              },
            }),
            h('div', { className: 'dcal-actions' },
              h('button', {
                type: 'button', className: 'dcal-btn', 'data-primary': true,
                'aria-label': '保存这个点子',
                disabled: busy || ideaEditDraft.trim().length === 0,
                onClick: () => commitIdeaEdit(idea),
              }, '保存'),
              h('button', {
                type: 'button', className: 'dcal-btn', 'data-quiet': true,
                onClick: () => setEditingIdea(null),
              }, '取消'))))
        : h('div', {
          key: idea.id,
          className: 'dcal-idea',
          'data-done': idea.done === true ? 'true' : 'false',
          'data-over': overIdea === idea.id ? 'true' : 'false',
          onDragOver: event => {
            if (idea.done === true) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            if (overIdea !== idea.id) setOverIdea(idea.id)
          },
          onDragLeave: () => setOverIdea(null),
          onDrop: event => dropIdea(event, idea),
        },
        h('button', {
          type: 'button',
          className: 'dcal-ideacheck',
          'data-on': idea.done === true,
          title: idea.done === true ? '放回点子（还没用掉）' : '标成已用掉：留在下面，不再占着列表',
          'aria-label': idea.done === true ? '放回这个点子' : '把这个点子标成已用掉',
          disabled: busy,
          onClick: () => toggleIdea(idea),
        }, '✓'),
        idea.done === true
          ? null
          : h('button', {
            type: 'button', className: 'dcal-ideagrip', tabIndex: -1, 'aria-hidden': true,
            title: '按住拖动排序', draggable: true,
            onDragStart: event => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'idea', id: idea.id }))
            },
          }, '⣿'),
        h('div', {
          className: 'dcal-ideabody',
          role: 'button',
          tabIndex: 0,
          title: '点一下改这个点子',
          'aria-label': '改这个点子的内容',
          onClick: event => {
            // A link rendered from the markdown is its own control: clicking it
            // follows the link and must not also flip the row into edit mode.
            if (event && event.target && event.target !== event.currentTarget) return
            beginIdeaEdit(idea)
          },
          onKeyDown: event => {
            if (event.target !== event.currentTarget) return
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            beginIdeaEdit(idea)
          },
        }, h('div', { className: 'dcal-md' }, renderMarkdown(idea.text))),
        h('div', { className: 'dcal-ideaops' },
          h('span', { className: 'dcal-ideatime', title: stamp(idea.at) },
            idea.source === 'ai' ? 'AI · ' : '', stamp(idea.at)),
          h('button', {
            type: 'button', className: 'dcal-ideamove', title: '往上挪一位',
            'aria-label': '把这个点子上移', disabled: busy || idea.done === true || index === 0,
            onClick: () => shiftIdea(index, -1),
          }, '↑'),
          h('button', {
            type: 'button', className: 'dcal-ideamove', title: '往下挪一位',
            'aria-label': '把这个点子下移', disabled: busy || idea.done === true || index === live.length - 1,
            onClick: () => shiftIdea(index, 1),
          }, '↓'),
          h('button', {
            type: 'button', className: 'dcal-recorddel', title: '删掉这个点子',
            'aria-label': '删掉这个点子', disabled: busy, onClick: () => removeIdea(idea),
          }, '×'))))
      const ideaComposer = h('div', { className: 'dcal-note2', style: { gap: 6 } },
        h('textarea', {
          className: 'dcal-notearea',
          'data-compact': 'true',
          value: ideaDraft,
          autoFocus: true,
          rows: 3,
          placeholder: '一个点子…可以写多行，也可以用 markdown',
          'aria-label': '新点子',
          onChange: event => setIdeaDraft(event.target.value),
          onKeyDown: event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setIdeaDraft('')
              setComposing(false)
              return
            }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              addIdea()
            }
          },
        }),
        h('div', { className: 'dcal-actions' },
          h('button', {
            type: 'button', className: 'dcal-btn', 'data-primary': true,
            disabled: busy || ideaDraft.trim().length === 0, onClick: addIdea,
          }, '存下'),
          h('button', {
            type: 'button', className: 'dcal-btn', 'data-quiet': true,
            onClick: () => { setIdeaDraft(''); setComposing(false) },
          }, '取消'),
          h('span', { className: 'dcal-hint', style: { flex: 1 } }, '存下就置顶；用掉的点子会收进下面')))
      return h(React.Fragment, null,
        h('div', { className: 'dcal-mask dcal-goalmask', onClick: close, 'aria-hidden': true }),
        h('div', { className: 'dcal-drawer dcal-goaldrawer', role: 'dialog', 'aria-label': `目标：${goal.title}` },
          h('div', { className: 'dcal-drawerhead' },
            h('i', { className: 'dcal-dot', style: { background: goal.color ?? 'var(--dsw-alias-brand-primary)' } }),
            h('b', { title: goal.title }, goal.title),
            h('span', { className: 'dcal-typebadge', 'data-kind': (goal.kind ?? 'practice') === 'work' ? 'work' : 'practice' },
              (goal.kind ?? 'practice') === 'work' ? '工作' : '练习'),
            h('span', { className: 'dcal-spacer' }),
            h('button', {
              type: 'button', className: 'dcal-iconbtn', title: '关闭（没保存的文字会先存下来）',
              'aria-label': '关闭目标进度', onClick: close,
            }, '×')),
          h('div', { className: 'dcal-goalpage' },
            status === null
              ? null
              : h('div', {
                className: 'dcal-goalstatus',
                role: 'status',
                'aria-live': 'polite',
                'data-error': status.error === true ? 'true' : 'false',
              },
                h('span', null, status.text),
                status.undo === null || status.undo === undefined
                  ? null
                  : h('button', {
                    type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy,
                    'aria-label': '撤销这条操作', onClick: undo,
                  }, '撤销'),
                h('button', {
                  type: 'button', className: 'dcal-iconbtn', title: '关闭提示', 'aria-label': '关闭这条提示',
                  onClick: () => setStatus(null),
                }, '×')),
            h('div', { className: 'dcal-sec' },
              h('div', { className: 'dcal-sechead' },
                h('b', null, '现状'), h('em', null, '覆盖写，只留现在的样子')),
              h('div', { className: 'dcal-snaps' },
                snapshotField('progress'),
                snapshotField('blockers')),
              h('div', { className: 'dcal-actions' },
                h('button', {
                  type: 'button', className: 'dcal-btn', 'data-primary': true,
                  disabled: busy || savingField !== null || closing || !changed,
                  title: '这两栏会覆盖，不是追加',
                  onClick: async () => {
                    const saved = await saveSnapshot(false)
                    // A successful save from the button returns the section to its
                    // reading state: the text is committed, so the textarea is closed.
                    if (saved !== false) setEditingField(null)
                  },
                }, savingField === 'snapshot' ? '保存中…' : '保存现状'),
                h('span', { className: 'dcal-hint', style: { flex: 1 } },
                  changed ? '有没保存的改动，关掉抽屉会先存下来。' : '想留痕就写进下面的时间线。'))),
            h('div', { className: 'dcal-sec' },
              h('div', { className: 'dcal-sechead' },
                h('b', null, '点子'),
                h('span', null, live.length > 0 ? `${live.length} 个还没用掉` : '还没攒下点子'),
                h('em', null, '一份点子清单，不会混进时间线'),
                h('button', {
                  type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy || composing,
                  'aria-label': '加一个点子', style: { marginLeft: 'auto' }, onClick: () => setComposing(true),
                }, '＋ 点子')),
              composing ? ideaComposer : null,
              live.length === 0
                ? (composing ? null : h('div', { className: 'dcal-ideaempty' },
                  '想到什么就先扔这儿：它既不是进度也不是卡点，攒着不用马上处理。'))
                : h('div', { className: 'dcal-ideas' }, live.map((idea, index) => ideaRow(idea, index))),
              used.length === 0
                ? null
                : h(React.Fragment, null,
                  h('button', {
                    type: 'button', className: 'dcal-ideasmore',
                    'aria-expanded': showUsed ? 'true' : 'false',
                    onClick: () => setShowUsed(value => !value),
                  }, `${showUsed ? '收起' : '看'}已用掉的 ${used.length} 个`),
                  showUsed ? h('div', { className: 'dcal-ideaused' }, used.map((idea, index) => ideaRow(idea, index))) : null),
              // The cap is real (the Host keeps the newest 80), so say so rather
              // than letting the oldest idea disappear without a word.
              live.length + used.length >= IDEA_CAP
                ? h('div', { className: 'dcal-drawerhint' },
                  `点子已满 ${IDEA_CAP} 条，再存新的会把最早的一条挤掉。`)
                : null),
            h('div', { className: 'dcal-sec' },
              h('div', { className: 'dcal-sechead' },
                h('b', null, '时间线'),
                h('span', null, log.length > 0 ? `${log.length} 条 · 只追加` : '只追加'),
                h('em', null, '怎么走到今天的')),
              h('div', { className: 'dcal-schedulerrow' },
                h('input', {
                  className: 'dcal-input', style: { flex: 1, minWidth: 130 }, value: draft,
                  placeholder: kind === 'blocker' ? '卡住的是什么？' : '记一条，回车就进时间线',
                  'aria-label': '记一条进展',
                  onChange: event => setDraft(event.target.value),
                  onKeyDown: event => {
                    if (event.key !== 'Enter') return
                    if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return
                    event.preventDefault()
                    addEntry()
                  },
                }),
                h('button', {
                  type: 'button', className: 'dcal-btn', disabled: busy || draft.trim().length === 0,
                  onClick: addEntry,
                }, '记下')),
              h('div', { className: 'dcal-kinds' },
                kinds.map(([id, label]) => h('button', {
                  key: id, type: 'button', className: 'dcal-kindbtn', 'data-on': kind === id,
                  onClick: () => setKind(id),
                }, label)),
                kind === 'blocker'
                  ? h('button', {
                    type: 'button', className: 'dcal-kindbtn', 'data-on': syncBlocker,
                    'aria-label': '同时更新当前卡点',
                    title: '这条卡点同时写进上面的「卡点」栏',
                    onClick: () => setSyncBlocker(value => !value),
                  }, syncBlocker ? '✓ 同时更新当前卡点' : '只记进时间线')
                  : null),
              log.length === 0
                ? h('div', { className: 'dcal-drawerhint' }, '还没有条目。做完一段、换个方向、撞上堵点，写一句。')
                : h('div', { className: 'dcal-tl' },
                  [...log].reverse().map(entry => (editingEntry === entry.id
                    ? h('div', { key: entry.id, className: 'dcal-tlitem' },
                      h('span', { className: 'dcal-tltime', title: stamp(entry.at) }, stamp(entry.at)),
                      h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 } },
                        h('textarea', {
                          className: 'dcal-notearea', 'data-compact': 'true', value: entryDraft, rows: 3,
                          'aria-label': '修改这条进展',
                          onChange: event => setEntryDraft(event.target.value),
                          onKeyDown: event => {
                            if (event.key === 'Escape') {
                              event.stopPropagation()
                              cancelEntryEdit()
                              return
                            }
                            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                              event.preventDefault()
                              commitEntryEdit()
                            }
                          },
                        }),
                        h('div', { className: 'dcal-kinds' },
                          kinds.map(([id, label]) => h('button', {
                            key: id, type: 'button', className: 'dcal-kindbtn', 'data-on': entryKind === id,
                            onClick: () => setEntryKind(id),
                          }, label))),
                        h('div', { className: 'dcal-actions' },
                          h('button', {
                            type: 'button', className: 'dcal-btn', 'data-primary': true,
                            'aria-label': '保存这条进展的修改',
                            disabled: busy || entryDraft.trim().length === 0, onClick: commitEntryEdit,
                          }, '保存'),
                          h('button', { type: 'button', className: 'dcal-btn', 'data-quiet': true, onClick: cancelEntryEdit }, '取消'))))
                    : h('div', { key: entry.id, className: 'dcal-tlitem' },
                      h('span', { className: 'dcal-tltime', title: stamp(entry.at) }, stamp(entry.at)),
                      h('span', { className: 'dcal-tlkind', 'data-kind': entry.kind ?? 'progress' },
                        kindLabel(entry.kind ?? 'progress')),
                      h('div', { className: 'dcal-tltext' }, h('div', { className: 'dcal-md' }, renderMarkdown(entry.text))),
                      entry.source === 'ai' ? h('span', { className: 'dcal-chip', title: 'AI 写的' }, 'AI') : null,
                      h('div', { className: 'dcal-tlactions' },
                        h('button', {
                          type: 'button', className: 'dcal-recordeditbtn', title: '改这条（时间不变）',
                          'aria-label': '修改这条进展', disabled: busy, onClick: () => beginEntryEdit(entry),
                        }, '改'),
                        h('button', {
                          type: 'button', className: 'dcal-recorddel', title: '删除这条',
                          'aria-label': '删除这条进展', disabled: busy, onClick: () => removeEntry(entry),
                        }, '×'))))))),
            // Notes already filed to this goal live in the right rail; showing
            // them here read-only is what makes this page feel like one place,
            // without creating a second, competing place to write them.
            (notes ?? []).length === 0
              ? null
              : h('div', { className: 'dcal-sec' },
                h('div', { className: 'dcal-sechead' },
                  h('b', null, '归到这个目标的记录'),
                  h('span', null, `${notes.length} 条 · 在右栏写`)),
                h('div', { className: 'dcal-tl' },
                  (notes ?? []).map(note => h('div', { key: note.id, className: 'dcal-tlitem' },
                    h('span', { className: 'dcal-tltime', title: note.day }, String(note.day ?? '').slice(5)),
                    h('div', { className: 'dcal-tltext' },
                      h('div', { className: 'dcal-md' }, renderMarkdown(note.text))))))),
            h('div', { className: 'dcal-drawerhint' },
              '四个栏各管一件事：现状覆盖写，点子越攒越多、用掉就收起，时间线只追加。'
              + '都能写 markdown，点一下变原文编辑。AI 也能读这些，你说改它才改。'))))
    }

    function GoalView(props) {
      const {
        state, busy, onPickDay, onGoalUpdate, onCreate, drafting, onCancel, onArchive, onSchedule, onLoadDay,
        onSnapshot, onEntryAdd, onEntryEdit, onEntryDelete, onEntryRestore,
        onIdeaAdd, onIdeaEdit, onIdeaDelete,
        onGoalMove, onGoalOrder, onGroupCreate, onGroupUpdate, onGroupDelete, onGroupToggle, onGroupOrder,
      } = props
      const [scheduling, setScheduling] = useState(null)
      const [openGoal, setOpenGoal] = useState(null)
      // The box being renamed, or the "new box" form: never both at once.
      const [renaming, setRenaming] = useState(null)
      const [creatingBox, setCreatingBox] = useState(false)
      const [overKey, setOverKey] = useState(null)
      const goals = state.goals ?? []
      const days = Object.keys(state.days).sort()
      const colorOf = goal => goal.color ?? '#4f7cff'
      // The drawer covers the card while it is open, so this button only ever
      // opens: a "收起" label here would be a control the user cannot reach.
      const pageButton = goal => h('button', {
        type: 'button', className: 'dcal-btn', disabled: busy,
        title: '打开这个目标的笔记本：进度、卡点、点子、时间线',
        onClick: () => setOpenGoal(goal.id),
      }, '笔记本')
      /** One line of the page at rest, so the drawer is never required. */
      const peek = goal => {
        const last = Array.isArray(goal.progressLog) && goal.progressLog.length > 0
          ? goal.progressLog[goal.progressLog.length - 1] : null
        const progress = (goal.progress ?? '').trim()
        const blockers = (goal.blockers ?? '').trim()
        const openIdeas = Array.isArray(goal.ideas)
          ? goal.ideas.filter(idea => idea.done !== true).length
          : (goal.ideaOpen ?? 0)
        if (progress.length === 0 && blockers.length === 0 && last === null && openIdeas === 0) return null
        return h('div', { className: 'dcal-goalpeek' },
          progress.length > 0 ? h('div', null, h('b', null, '进度 '), h('span', null, markdownLine(progress))) : null,
          blockers.length > 0
            ? h('div', null, h('i', null, '卡点 '), h('span', null, markdownLine(blockers)))
            : null,
          openIdeas > 0
            ? h('div', null, h('b', null, '点子 '), h('span', null, `${openIdeas} 个还没用掉`))
            : null,
          progress.length === 0 && blockers.length === 0 && last !== null
            ? h('div', null, h('b', null, '最近 '), h('span', null, markdownLine(last.text)))
            : null)
      }
      const scheduleButton = goal => h('button', {
        type: 'button', className: 'dcal-btn', 'data-quiet': true, disabled: busy,
        title: '把这个目标排进任意一天的一个空块',
        onClick: () => setScheduling(current => (current === goal.id ? null : goal.id)),
      }, scheduling === goal.id ? '收起排程' : '排进日程')
      const scheduler = goal => (scheduling === goal.id
        ? h(GoalScheduler, {
          key: `schedule-${goal.id}`,
          goal,
          state,
          busy,
          onCancel: () => setScheduling(null),
          onSchedule,
          onLoadDay,
        })
        : null)

      const gridStart = shift(weekStart(state.today), -12 * 7)
      const gridEnd = weekEnd(state.today)
      const gridDays = []
      for (let day = gridStart; day <= gridEnd; day = shift(day, 1)) gridDays.push(day)

      const statsFor = goal => {
        const counted = new Map()
        const hits = []
        // "排了没做" only counts past days: a block just scheduled for today is
        // the plan working, not a debt.
        let missed = 0
        for (const day of days) {
          const tagged = state.days[day].blocks.filter(block => block.goalId === goal.id)
          missed += tagged.filter(block => block.status !== 'done' && day < state.today).length
          const done = tagged.filter(block => block.status === 'done')
          if (done.length === 0) continue
          counted.set(day, done.length)
          hits.push({ day, count: done.length })
        }
        const since = shift(state.today, -6)
        const weekCount = hits.filter(hit => hit.day >= since).reduce((sum, hit) => sum + hit.count, 0)
        let streak = 0
        let walk = counted.has(state.today) ? state.today : shift(state.today, -1)
        while (counted.has(walk)) {
          streak += 1
          walk = shift(walk, -1)
        }
        return {
          counted,
          missed,
          total: hits.reduce((sum, hit) => sum + hit.count, 0),
          dayCount: counted.size,
          weekCount,
          streak,
          recent: hits.slice(-6).reverse(),
        }
      }

      const plannedToday = goal =>
        (state.days[state.today]?.blocks ?? []).filter(block => block.goalId === goal.id)

      const currentRound = goal => {
        const since = typeof goal.roundStartedAt === 'string' ? goal.roundStartedAt : null
        let planned = 0
        let done = 0
        for (const day of days) {
          if (since !== null && day < since) continue
          for (const block of state.days[day].blocks) {
            if (block.goalId !== goal.id) continue
            planned += 1
            if (block.status === 'done') done += 1
          }
        }
        return { planned, done }
      }

      const roundStrip = goal => {
        const round = goal.round ?? 1
        const total = goal.rounds
        const finished = goal.done === true
        if (total === null || total === undefined) {
          return [h('span', { key: 'label' }, finished ? '已收尾' : `第 ${round} 轮`)]
        }
        const dots = []
        for (let number = 1; number <= total; number += 1) {
          const stateOfDot = number < round || (finished && number <= round)
            ? 'closed'
            : number === round ? 'now' : 'open'
          dots.push(h('i', {
            key: number, className: 'dcal-round', 'data-state': stateOfDot, title: `第 ${number} 轮`,
          }, String(number)))
        }
        dots.push(h('span', { key: 'label' }, finished ? `共 ${total} 轮 · 已收尾` : `第 ${round}/${total} 轮`))
        return dots
      }

      const heat = (stats, color) => h('div', { className: 'dcal-heat' },
        gridDays.map(day => {
          const count = stats.counted.get(day) ?? 0
          const level = count === 0 ? 0 : count === 1 ? 0.32 : count === 2 ? 0.62 : 1
          return h('i', {
            key: day,
            title: count === 0 ? `${day} · 没做` : `${day} · ${count} 次`,
            style: count === 0 ? undefined : { background: color, opacity: level },
            onClick: () => onPickDay(day),
          })
        }))

      const legend = color => h('div', { className: 'dcal-heatlegend' },
        h('span', null, '少'),
        h('b', null),
        h('b', { style: { background: color, opacity: 0.32 } }),
        h('b', { style: { background: color, opacity: 0.62 } }),
        h('b', { style: { background: color, opacity: 1 } }),
        h('span', null, '多'))

      const workCard = goal => {
        const stats = statsFor(goal)
        const round = currentRound(goal)
        const todayPlan = plannedToday(goal)
        const current = goal.round ?? 1
        const closed = goal.roundLog ?? []
        const last = closed.length > 0 ? closed[closed.length - 1] : null
        const color = colorOf(goal)
        const finished = goal.done === true
        const lastRound = goal.rounds !== null && goal.rounds !== undefined && current >= goal.rounds
        return h('div', {
          key: goal.id,
          className: 'dcal-goalcard',
          draggable: true,
          onDragStart: event => onGoalDragStart(event, goal),
        },
          h('div', { className: 'dcal-goalhead' },
            h('i', { className: 'dcal-dot', style: { background: color } }),
            h('span', { title: goal.title }, goal.title),
            h('span', {
              className: 'dcal-typebadge',
              'data-kind': finished ? 'done' : 'work',
            }, finished ? '已收尾' : '工作'),
            h('span', { className: 'dcal-spacer' }),
            pageButton(goal),
            goalMenu(goal)),
          h('div', { className: 'dcal-rounds' }, roundStrip(goal)),
          h('div', { className: 'dcal-goalstat' },
            h('span', null, '本轮 ', h('b', null, String(round.done)), `/${round.planned} 块`),
            h('span', null, '累计 ', h('b', null, String(stats.total)), ` 块 · ${stats.dayCount} 天`),
            h('span', null, '近 7 天 ', h('b', null, String(stats.weekCount))),
            todayPlan.length > 0
              ? h('span', null, `今天已排 ${todayPlan.length} 块 · ${todayPlan.map(block => block.start).join('、')}`)
              : null,
            !finished && typeof goal.roundStartedAt === 'string'
              ? h('span', null, `本轮始于 ${goal.roundStartedAt.slice(5)}`)
              : null,
            last !== null && last.at !== null ? h('span', null, `上一轮收于 ${last.at.slice(5)}`) : null),
          heat(stats, color),
          legend(color),
          peek(goal),
          h('div', { className: 'dcal-goalactions' },
            finished
              ? h('button', {
                type: 'button', className: 'dcal-btn', disabled: busy,
                onClick: () => onGoalUpdate({ goal_id: goal.id, goal_done: false }, '已重新打开这个工作'),
              }, '重新打开')
              : h(React.Fragment, null,
                scheduleButton(goal),
                h('button', {
                  type: 'button', className: 'dcal-btn', 'data-primary': true, disabled: busy,
                  onClick: () => onGoalUpdate({ goal_id: goal.id, advance_round: true },
                    lastRound ? '这个工作收尾了' : `已进入第 ${current + 1} 轮`),
                }, lastRound ? `第 ${current} 轮做完 · 收尾` : `第 ${current} 轮做完 → 第 ${current + 1} 轮`),
                h('button', {
                  type: 'button', className: 'dcal-btn', disabled: busy,
                  onClick: () => onGoalUpdate({ goal_id: goal.id, goal_done: true }, '这个工作收尾了'),
                }, '直接收尾'))),
          scheduler(goal),
          goal.note ? h('div', { className: 'dcal-goalempty' }, goal.note) : null,
          h('div', { className: 'dcal-goalempty' },
            '工作按轮推进：这一轮的活干完了你点一下，才记成一轮结束；块打勾不算。'))
      }

      const practiceCard = goal => {
        const stats = statsFor(goal)
        const color = colorOf(goal)
        const todayPlan = plannedToday(goal)
        return h('div', {
          key: goal.id,
          className: 'dcal-goalcard',
          draggable: true,
          onDragStart: event => onGoalDragStart(event, goal),
        },
          h('div', { className: 'dcal-goalhead' },
            h('i', { className: 'dcal-dot', style: { background: color } }),
            h('span', { title: goal.title }, goal.title),
            h('span', { className: 'dcal-typebadge', 'data-kind': 'practice' }, '练习'),
            h('span', { className: 'dcal-spacer' }),
            pageButton(goal),
            goalMenu(goal)),
          h('div', { className: 'dcal-goalstat' },
            h('span', null, h('b', null, String(stats.total)), ' 次完成'),
            h('span', null, h('b', null, String(stats.dayCount)), ' 天'),
            h('span', null, '近 7 天 ', h('b', null, String(stats.weekCount))),
            todayPlan.length > 0
              ? h('span', null, `今天已排 ${todayPlan.length} 块 · ${todayPlan.map(block => block.start).join('、')}`)
              : null,
            stats.missed > 0
              ? h('span', null, `${stats.missed} 块排了没做`)
              : null,
            h('span', null, stats.streak > 1 ? `连续 ${stats.streak} 天` : stats.dayCount > 0 ? '今天就接上' : '还没开始')),
          heat(stats, color),
          legend(color),
          peek(goal),
          h('div', { className: 'dcal-goalactions' }, scheduleButton(goal)),
          scheduler(goal),
          stats.recent.length === 0
            ? h('div', { className: 'dcal-goalempty' }, '还没在这个目标上完成过块。')
            : h('div', { className: 'dcal-recent' },
              stats.recent.map(hit => h('span', { key: hit.day }, `${hit.day.slice(5)} ×${hit.count}`))))
      }

      const untagged = days.reduce((sum, day) =>
        sum + state.days[day].blocks.filter(block => block.status === 'done' && !block.goalId).length, 0)

      const groups = state.goalGroups ?? []
      const byGroup = id => goals.filter(goal => (goal.groupId ?? null) === id)
      const loose = byGroup(null)

      /**
       * Default open/closed per box, used until the user makes a choice for that
       * box. A box with work in flight or activity this week is worth showing;
       * an idle one folds to a single row. Work boxes come first on the shelf.
       */
      const isOpen = group => {
        if (group.collapsed !== null && group.collapsed !== undefined) return group.collapsed === false
        const held = byGroup(group.id)
        const active = held.some(goal => statsFor(goal).weekCount > 0)
        const working = held.some(goal => (goal.kind ?? 'practice') === 'work' && goal.done !== true)
        return active || working
      }
      const shelf = groups
        .map((group, index) => ({ group, index }))
        .sort((left, right) => {
          // Work in flight pulls its box up; otherwise the explicit order wins.
          const workOf = entry => byGroup(entry.group.id)
            .some(goal => (goal.kind ?? 'practice') === 'work' && goal.done !== true) ? 0 : 1
          const byWork = workOf(left) - workOf(right)
          if (byWork !== 0) return byWork
          const byOrder = (left.group.order ?? left.index) - (right.group.order ?? right.index)
          return byOrder !== 0 ? byOrder : left.index - right.index
        })
        .map(entry => entry.group)

      const card = goal => ((goal.kind ?? 'practice') === 'work' ? workCard(goal) : practiceCard(goal))
      /**
       * Card order inside a box, exactly as asked: active in the last seven days
       * first, then unfinished before finished, then the user's own order. The
       * point of the box is "the things I am actually touching right now come
       * first"; a stale goal should sink without the user sorting anything.
       */
      const sortGoals = list => list
        .map((goal, index) => ({ goal, index }))
        .sort((left, right) => {
          const activeOf = entry => (statsFor(entry.goal).weekCount > 0 ? 0 : 1)
          const finishedOf = entry => {
            if ((entry.goal.kind ?? 'practice') === 'work') return entry.goal.done === true ? 1 : 0
            // A practice goal is never "finished": it is live, or it has lapsed.
            return 0
          }
          const orderOf = entry => entry.goal.order ?? Number.MAX_SAFE_INTEGER
          return activeOf(left) - activeOf(right)
            || finishedOf(left) - finishedOf(right)
            || orderOf(left) - orderOf(right)
            || left.index - right.index
        })
        .map(entry => entry.goal)

      /**
       * Dropping a card onto another card writes a new `order` for the dragged
       * one: the two are adjacent neighbours at the moment of the drop, so the
       * midpoint between their orders is a stable "put it here" that survives
       * the activity-first sort above. Without this the third sort tier would be
       * unreachable from the panel and only the agent could ever set it.
       */
      const onCardDrop = async (event, target, sameBox) => {
        event.preventDefault()
        event.stopPropagation()
        setOverKey(null)
        const payload = readDrag(event)
        if (payload?.kind !== 'goal' || payload.id === target.id) return
        if (!sameBox) {
          // Dropped on a card that lives elsewhere: fall back to filing, which is
          // what the user most likely meant.
          return
        }
        const siblings = sortGoals(byGroup(target.groupId ?? null))
        const at = siblings.findIndex(goal => goal.id === target.id)
        if (at < 0) return
        const before = at > 0 ? siblings[at - 1].order : null
        const after = siblings[at].order
        const low = Number.isFinite(before) ? before : 0
        const high = Number.isFinite(after) ? after : low + 2
        const next = Math.abs(high - low) < 0.0001 ? high + 1 : (low + high) / 2
        await onGoalOrder(payload.id, next)
      }

      const grid = (list, boxId) => h('div', { className: 'dcal-goals' },
        sortGoals(list).map(goal => {
          const el = card(goal)
          // Wrap rather than mutate: the card itself stays exactly as it was.
          return h('div', {
            key: goal.id,
            style: { minWidth: 0, display: 'flex' },
            onDragOver: event => {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
            },
            onDrop: event => onCardDrop(event, goal, (goal.groupId ?? null) === boxId),
          }, el)
        }))

      const readDrag = event => {
        try {
          return JSON.parse(event.dataTransfer.getData('text/plain'))
        } catch {
          return null
        }
      }
      const onBoxDragStart = (event, group) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'box', id: group.id }))
      }
      /**
       * Dropping a box on another box reorders the shelf: the dragged box takes
       * the target's slot and everything else shifts around it. Dropping it on
       * itself is a no-op, not a jump to the top.
       *
       * A goal dropped here is filed into the target box. That case matters most
       * when the box is folded: the header is the only part on screen, so this
       * is the only way to drop a card into a collapsed box.
       */
      const onBoxDrop = async (event, targetId) => {
        event.preventDefault()
        event.stopPropagation()
        setOverKey(null)
        const payload = readDrag(event)
        if (payload === null) return
        if (payload.kind === 'goal') {
          await onGoalMove(payload.id, targetId)
          return
        }
        if (payload.kind !== 'box') return
        const ids = shelf.map(group => group.id)
        const from = ids.indexOf(payload.id)
        const to = ids.indexOf(targetId)
        if (from < 0 || to < 0 || from === to) return
        ids.splice(to, 0, ids.splice(from, 1)[0])
        await onGroupOrder(ids)
      }
      const onGoalDropInBox = async (event, groupId) => {
        event.preventDefault()
        event.stopPropagation()
        setOverKey(null)
        const payload = readDrag(event)
        if (payload?.kind !== 'goal') return
        await onGoalMove(payload.id, groupId)
      }
      const onGoalDragStart = (event, goal) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'goal', id: goal.id }))
      }
      const onGoalDropLoose = async event => {
        event.preventDefault()
        setOverKey(null)
        const payload = readDrag(event)
        if (payload?.kind !== 'goal') return
        await onGoalMove(payload.id, null)
      }

      const goalMenu = goal => h(PopMenu, {
        label: '⋯',
        title: '这个目标的操作',
        busy,
        items: [
          { key: 'schedule', label: '排进日程', onSelect: () => setScheduling(goal.id) },
          { key: 'page', label: '笔记本（进度 / 卡点 / 点子）', onSelect: () => setOpenGoal(goal.id) },
          // Catching a thought is the one thing worth a shorter path than the
          // page itself: this opens the notebook with the idea composer already
          // focused, so "I just thought of something" is one click, not three.
          { key: 'idea', label: '记一个点子', onSelect: () => setOpenGoal({ id: goal.id, composing: true }) },
          ...groups
            .filter(group => group.id !== (goal.groupId ?? null))
            .map(group => ({
              key: `to-${group.id}`,
              label: `移到「${group.title}」`,
              onSelect: () => onGoalMove(goal.id, group.id),
            })),
          ...((goal.groupId ?? null) === null
            ? []
            : [{ key: 'unfile', label: '移出盒子，放到页面上', onSelect: () => onGoalMove(goal.id, null) }]),
          { key: 'archive', label: '归档', danger: true, onSelect: () => onArchive(goal) },
        ],
      })

      /**
       * Reordering must not offer a move the shelf will not show. Work boxes are
       * pinned above the rest, so "up" past one of those is a no-op that would
       * look broken; those entries are disabled with the reason instead.
       */
      const pinnedFloor = shelf.findIndex(item => byGroup(item.id)
        .some(goal => (goal.kind ?? 'practice') === 'work' && goal.done !== true))
      const pinnedCount = shelf.filter(item => byGroup(item.id)
        .some(goal => (goal.kind ?? 'practice') === 'work' && goal.done !== true)).length
      const moveBy = (group, delta) => {
        const ids = shelf.map(item => item.id)
        const at = ids.indexOf(group.id)
        const to = at + delta
        if (at < 0 || to < 0 || to >= ids.length) return
        ids.splice(to, 0, ids.splice(at, 1)[0])
        onGroupOrder(ids)
      }
      /** A box may not move above the pinned work block unless it is part of it. */
      const canMove = (group, delta) => {
        const at = shelf.findIndex(item => item.id === group.id)
        if (at < 0) return false
        const to = at + delta
        if (to < 0 || to >= shelf.length) return false
        const isWorkBox = pinnedFloor >= 0
          && shelf.slice(0, pinnedCount).some(item => item.id === group.id)
        if (isWorkBox) return true
        return to >= pinnedCount
      }

      const boxMenu = group => h(PopMenu, {
        label: '⋯',
        title: `「${group.title}」的操作`,
        busy,
        items: [
          { key: 'rename', label: '重命名', onSelect: () => setRenaming({ id: group.id, title: group.title }) },
          { key: 'icon', label: '换个图标', onSelect: () => setRenaming({ id: group.id, title: group.title, focusIcon: true }) },
          {
            key: 'up',
            label: '上移一层',
            disabled: !canMove(group, -1),
            hint: canMove(group, -1) ? undefined : '工作型盒子固定在最前面',
            onSelect: () => moveBy(group, -1),
          },
          {
            key: 'down',
            label: '下移一层',
            disabled: !canMove(group, 1),
            onSelect: () => moveBy(group, 1),
          },
          {
            key: 'auto',
            label: '展开时机改回自动',
            hint: '让面板按近 7 天活跃 / 进行中的工作自己决定',
            disabled: group.collapsed === null || group.collapsed === undefined,
            onSelect: () => onGroupUpdate({ group_id: group.id, collapsed: null }),
          },
          { key: 'delete', label: `删除盒子（${group.count} 个目标会回到页面）`, danger: true, onSelect: () => onGroupDelete(group) },
        ],
      })

      const box = group => {
        const held = byGroup(group.id)
        const open = isOpen(group)
        return h('div', {
          key: group.id,
          className: 'dcal-box',
          'data-open': open ? 'true' : 'false',
          'data-over': overKey === `box:${group.id}` ? 'true' : 'false',
          onDragOver: event => {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            if (overKey !== `box:${group.id}`) setOverKey(`box:${group.id}`)
          },
          onDrop: event => onGoalDropInBox(event, group.id),
          onDragLeave: () => setOverKey(null),
        },
        h(GoalBoxHead, {          group,
          goals: held,
          open,
          over: overKey === `box:${group.id}`,
          statsFor,
          gridDays,
          menu: boxMenu(group),
          onToggle: () => onGroupToggle(group, !open),
          onDragStart: onBoxDragStart,
          onDrop: event => onBoxDrop(event, group.id),
          onDragOver: (event, key) => {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            if (overKey !== key) setOverKey(key)
          },
          onDragLeave: () => setOverKey(null),
        }),
        open
          ? h('div', { className: 'dcal-boxbody' },
            held.length === 0
              // An empty box must say how it gets filled: drag from the loose
              // shelf, or file a goal into it from that goal's own menu.
              ? h('div', { className: 'dcal-boxempty' },
                '暂无目标，可从未分类拖入')
              : grid(held, group.id))
          : null)
      }

      return h('div', null,
        h('div', { className: 'dcal-actions', style: { marginBottom: 10 } },
          h('span', { className: 'dcal-hint' }, '盒子只是分类，卡片还是原来的卡片；没归类的目标就放在页面上。'),
          h('span', { className: 'dcal-spacer' }),
          drafting || renaming !== null || creatingBox
            ? null
            : h(PopMenu, {
              label: '＋',
              title: '新建目标或分类盒',
              primary: false,
              busy,
              items: [
                { key: 'goal', label: '新建目标', onSelect: () => onCreate() },
                { key: 'box', label: '新建分类盒', onSelect: () => { setCreatingBox(true); onCancel() } },
              ],
            })),
        renaming !== null
          ? h(BoxForm, {
            busy,
            mode: 'rename',
            initial: renaming.title,
            initialIcon: shelf.find(group => group.id === renaming.id)?.icon ?? '',
            focusIcon: renaming.focusIcon === true,
            onCancel: () => setRenaming(null),
            onSubmit: payload => {
              onGroupUpdate({ group_id: renaming.id, title: payload.title, icon_text: payload.icon })
                .then(worked => { if (worked !== false) setRenaming(null) })
            },
          })
          : null,
        creatingBox
          ? h(BoxForm, {
            busy,
            mode: 'create',
            initial: '',
            initialIcon: '',
            onCancel: () => setCreatingBox(false),
            onSubmit: payload => {
              onGroupCreate(payload).then(worked => { if (worked !== false) setCreatingBox(false) })
            },
          })
          : null,
        drafting
          ? h(GoalForm, {
            busy,
            groups: shelf,
            onCancel,
            onSubmit: payload => onCreate(payload),
          })
          : null,
        goals.length === 0 && groups.length === 0
          ? h('div', { className: 'dcal-card' },
            h('div', { className: 'dcal-goalhead' }, h('span', null, '还没有目标')),
            h('div', { className: 'dcal-goalempty' },
              '加一个（比如「练钢琴」或「把解析器做完」），再在块上挂它，这里就会长出记录。'))
          : h(React.Fragment, null,
            groups.length === 0
              ? null
              : h('div', { className: 'dcal-boxes' }, shelf.map(box)),
            loose.length === 0
              ? null
              : h('div', {
                style: { marginTop: groups.length === 0 ? 0 : 12 },
                onDragOver: event => {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  if (overKey !== 'loose') setOverKey('loose')
                },
                onDragLeave: () => setOverKey(null),
                onDrop: onGoalDropLoose,
              },
              h('div', { className: 'dcal-loosehead' },
                h('b', null, groups.length === 0 ? '全部目标' : '未分类'),
                h('span', null, `${loose.length} 个 · 拖到盒子上就能归类`)),
              grid(loose, null))),
        untagged > 0
          ? h('div', { className: 'dcal-hint', style: { marginTop: 10 } },
            `还有 ${untagged} 个完成的块没挂目标——挂上它们才会出现在上面这些卡里。`)
          : null,
        // The page opens as a drawer: the goal list stays behind it, so writing
        // down "where this stands" never costs the overview of the other goals.
        openGoal === null
          ? null
          : (() => {
            // `openGoal` is either a goal id (the notebook button) or
            // `{ id, composing }` (the "记一个点子" menu entry).
            const wanted = typeof openGoal === 'object' && openGoal !== null ? openGoal.id : openGoal
            const composing = typeof openGoal === 'object' && openGoal !== null && openGoal.composing === true
            const goal = goals.find(item => item.id === wanted)
            if (goal === undefined) return null
            return h(GoalNotebook, {
              key: `notebook-${goal.id}`,
              goal,
              busy,
              today: state.today,
              startComposing: composing,
              // Read-only: the timeline is written here, but a note filed to this
              // goal was written in the rail and stays editable there.
              notes: (state.notes ?? []).filter(note => note.topic?.kind === 'goal' && note.topic?.id === goal.id),
              onClose: () => setOpenGoal(null),
              onSnapshot,
              onEntryAdd,
              onEntryEdit,
              onEntryDelete,
              onEntryRestore,
              onIdeaAdd,
              onIdeaEdit,
              onIdeaDelete,
            })
          })())
    }

    function CalendarPage() {
      const [view, setView] = useState('day')
      const [cursor, setCursor] = useState(todayString())
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState(false)
      const [selectedId, setSelectedId] = useState(null)
      const [adding, setAdding] = useState(null)
      const [learning, setLearning] = useState(null)
      const [overKey, setOverKey] = useState(null)
      const [drawer, setDrawer] = useState(false)
      const [draft, setDraft] = useState('')
      const [aimDraft, setAimDraft] = useState('')
      const [poolDraft, setPoolDraft] = useState('')
      const [copied, setCopied] = useState(false)
      const [drafting, setDrafting] = useState(false)
      const seq = useRef(0)

      // The sidebar timer can ask the panel to reveal a block: switch to that
      // day and open its editor.
      useEffect(() => {
        const listener = blockId => {
          setView('day')
          setCursor(todayString())
          setSelectedId(blockId)
          setAdding(null)
          setLearning(null)
        }
        focusListeners.add(listener)
        return () => focusListeners.delete(listener)
      }, [])

      const range = useMemo(() => {
        if (view === 'goals') {
          // The goal cards schedule into today/tomorrow, so that window is
          // always read even when the cursor sits on another week.
          const today = todayString()
          const start = shift(weekStart(cursor), -12 * 7)
          const from = start <= today ? start : today
          const to = weekEnd(cursor) >= shift(today, 1) ? weekEnd(cursor) : shift(today, 1)
          return { from, to }
        }
        if (view === 'month') return { from: weekStart(monthStart(cursor)), to: weekEnd(monthEnd(cursor)) }
        if (view === 'week') {
          const start = weekStart(cursor)
          return { from: start, to: shift(start, 6) }
        }
        return { from: cursor, to: cursor }
      }, [view, cursor])

      const refresh = useCallback(async () => {
        const ticket = ++seq.current
        try {
          const payload = await api.state(range.from, range.to)
          if (ticket === seq.current && payload?.state) {
            setState(payload.state)
            setError('')
          }
        } catch (problem) {
          if (ticket === seq.current) setError(String(problem?.message ?? problem))
        }
      }, [range.from, range.to])

      useEffect(() => {
        refresh()
        const timer = setInterval(refresh, 5000)
        return () => clearInterval(timer)
      }, [refresh])

      useEffect(() => {
        if (notice === null) return undefined
        const timer = setTimeout(() => setNotice(null), 6000)
        return () => clearTimeout(timer)
      }, [notice])

      const act = useCallback(async (action, payload, message, undo) => {
        // A click handler passed straight to `onClick` receives a React event. It
        // cannot be serialized, and JSON.stringify only reports a circular
        // structure, so name the real mistake here instead.
        if (payload !== null && typeof payload === 'object' && 'nativeEvent' in payload) {
          const reason = `内部错误：${action} 收到的是 DOM 事件，不是数据`
          setError(reason)
          return { ok: false, error: reason }
        }
        setBusy(true)
        try {
          const result = await api.act(action, payload)
          setError('')
          await refresh()
          if (typeof message === 'string') setNotice({ text: message, undo: undo ?? null })
          return { ok: true, result }
        } catch (problem) {
          setError(String(problem?.message ?? problem))
          return { ok: false, error: String(problem?.message ?? problem) }
        } finally {
          setBusy(false)
        }
      }, [refresh])

      const runUndo = async () => {
        if (notice?.undo === null || notice?.undo === undefined) return
        const pending = notice.undo
        setNotice(null)
        setBusy(true)
        try {
          if (Array.isArray(pending.steps)) {
            for (const step of pending.steps) await api.act(step.action, step.payload)
            await refresh()
            setNotice({ text: pending.message ?? '已恢复', undo: null })
            return
          }
          // Restoring a deleted box is two writes — recreate it, then file its
          // goals back — and the second half must not be skipped on failure.
          if (pending.action === 'goal_group_restore') {
            const { group_id: groupId, goal_ids: goalIds, ...fields } = pending.payload
            const created = await api.act('goal_group_add', fields)
            const newId = created?.group?.id
            if (typeof newId !== 'string') throw new Error('盒子没恢复，再试一次')
            for (const goalId of goalIds ?? []) {
              await api.act('goal_update', { goal_id: goalId, group_id: newId })
            }
            await refresh()
            setNotice({ text: pending.message ?? '已恢复盒子', undo: null })
            return
          }
          await act(pending.action, pending.payload, pending.message ?? '已恢复')
        } catch (problem) {
          setError(String(problem?.message ?? problem))
        } finally {
          setBusy(false)
        }
      }

      if (state === null) {
        return h(React.Fragment, null,
          h('style', null, CSS),
          h('div', { className: 'dcal-page' },
            h('div', { className: 'dcal-head' }, h('div', { className: 'dcal-title' }, '日程')),
            h('div', { className: 'dcal-main' },
              error.length > 0
                ? h('div', { className: 'dcal-error' }, `${error}\n（页面通过 /api/dsh-calendar 读取数据：确认插件已启用）`)
                : h('div', { className: 'dcal-hint' }, '正在读取日程…'))))
      }

      const windows = state.windows ?? WINDOWS
      /**
       * The notebook's callbacks resolve to `true` on success, or to
       * `{ ok: false, error }`. Reducing a failure to a bare `false` here is what
       * made the old page say a generic "再点一次" for a byte-limit rejection or a
       * stale id; the real reason is already in `act`'s result.
       */
      const report = result => (result.ok === true ? true : { ok: false, error: result.error ?? '' })
      const selected = selectedId === null
        ? null
        : Object.values(state.days).flatMap(day => day.blocks).find(block => block.id === selectedId) ?? null
      const todayEntry = state.days[state.today]
      const todayText = todayEntry === undefined
        ? '今天不在当前视图'
        : `今天 ${todayEntry.done}/${todayEntry.blocks.length} 块`

      const onDragStart = (event, block) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'block', id: block.id }))
      }
      const onPoolDragStart = (event, item) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'pool', id: item.id }))
      }
      const onDrop = async (event, day, period, slot) => {
        event.preventDefault()
        setOverKey(null)
        let payload
        try {
          payload = JSON.parse(event.dataTransfer.getData('text/plain'))
        } catch {
          return
        }
        if (payload?.kind === 'block') await act('move', { block_id: payload.id, date: day, period, slot }, '已移动')
        else if (payload?.kind === 'pool') await act('pool_take', { id: payload.id, date: day, period, slot }, '已排进今天')
      }
      const onDragOver = (event, key) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        if (overKey !== key) setOverKey(key)
      }
      const onDragLeave = () => setOverKey(null)

      const aiPrompt = `帮我把 ${cursor} 的日程排一下：先用 calendar_read 看 ${cursor} 各块的空闲情况和时段，`        + '再用 calendar_write 的 plan 只往空块里排，我自己已经排好的块和固定锚点不要动，有冲突就列出来给我。'
        + '能挂到目标上的块用 goal_id 挂上；工作型目标按轮推进，一轮是否结束由我判断，不要替我推进。'
        + '今天如果运动会卡住了我，就在 body 里给我换个轻的，不要自己记完成。'

      const copyPrompt = async () => {
        try {
          await navigator.clipboard.writeText(aiPrompt)
          setCopied(true)
          setTimeout(() => setCopied(false), 1800)
        } catch {
          setError('复制失败：浏览器拒绝了剪贴板访问，可以直接在对话里让 AI「排今天的日程」。')
        }
      }

      const deleteBlock = async block => {
        const undo = {
          action: 'add',
          payload: {
            date: block.day ?? cursor,
            period: block.period,
            slot: block.slot,
            title: block.title,
            kind: block.kind,
            goal_id: block.goalId ?? null,
            start: block.start,
            end: block.end,
          },
          message: '已恢复这个块',
        }
        const found = Object.entries(state.days).find(([, day]) =>
          day.blocks.some(candidate => candidate.id === block.id))
        undo.payload.date = found?.[0] ?? cursor
        setSelectedId(null)
        await act('delete', { block_id: block.id }, '已删除', undo)
      }

      const deleteNote = async note => {
        await act('note_delete', { note_id: note.id }, '已删除记录', {
          action: 'note_add',
          payload: { text: note.text, kind: note.kind, date: note.day },
          message: '已恢复这条记录',
        })
      }

      const deletePool = async item => {
        await act('pool_delete', { pool_id: item.id }, '已从池子删除', {
          action: 'pool_add',
          payload: { title: item.title, kind: item.kind, goal_id: item.goalId },
          message: '已恢复到池子',
        })
      }

      const fileNote = (note, kind, id) => {
        const payload = kind === null
          ? { note_id: note.id }
          : { note_id: note.id, topic_kind: kind, topic_id: id }
        act('note_topic', payload, kind === null ? '已放回收件箱' : '已归类')
      }

      /**
       * A captured thought may turn out to be a task. Moving it into the backlog
       * keeps the promise that nothing has to be scheduled on the day it was
       * written: the backlog has no date and never expires.
       */
      const toBacklog = async note => {
        const added = await act('pool_add', { title: note.text, kind: 'learn' })
        if (!added.ok) return
        const poolId = added.result?.poolItem?.id
        const removed = await act('note_delete', { note_id: note.id })
        if (!removed.ok) return
        setNotice({
          text: '已转成待办，可以排到任意一天',
          undo: {
            steps: [
              ...(poolId ? [{ action: 'pool_delete', payload: { pool_id: poolId } }] : []),
              { action: 'note_add', payload: { text: note.text, kind: note.kind, date: note.day } },
            ],
            message: '已恢复成记录',
          },
        })
      }

      const newCollection = async (note, title) => {
        const added = await act('collection_add', { title }, '已建合集')
        const collectionId = added.result?.collection?.id
        if (collectionId === undefined) return
        await act('note_topic', {
          note_id: note.id, topic_kind: 'collection', topic_id: collectionId,
        }, `已归到「${title}」`)
      }

      const dayView = h(DayView, {
        state,
        cursor, selectedId, adding, learning, overKey, windows, busy,
        onReview: item => act('review_done', { review_id: item.id }, '复习完，下次间隔更长'),
        onSelect: block => {
          setLearning(null)
          setSelectedId(block === null ? null : block.id)
          setAdding(null)
        },
        onToggle: block => {
          if (block.status === 'done') act('reopen', { block_id: block.id }, '已标回未完成')
          else setLearning(block.id)
        },
        onLearn: async (block, text) => {
          const done = await act('complete', { block_id: block.id, learned: text }, '完成，已排进复习')
          if (done.ok) setLearning(null)
        },
        onCancelLearn: async block => {
          const done = await act('complete', { block_id: block.id }, '完成')
          if (done.ok) setLearning(null)
        },
        onSave: async (block, fields) => {
          const saved = await act('edit', { block_id: block.id, ...fields }, '已保存')
          if (saved.ok) setSelectedId(null)
        },
        onRecordAdd: async (block, text) => {
          const added = await act('record_add', { block_id: block.id, text })
          return added.ok
        },
        onRecordEdit: async (block, recordId, text) => {
          const record = (block.records ?? []).find(item => item.id === recordId)
          const edited = await act('record_edit', { block_id: block.id, record_id: recordId, text }, '记录已修改', {
            action: 'record_edit',
            payload: { block_id: block.id, record_id: recordId, text: record?.text ?? '' },
            message: '已恢复原来的文字',
          })
          return edited.ok
        },
        onRecordDelete: async (block, record) => {
          await act('record_delete', { block_id: block.id, record_id: record.id }, '已删除这条记录', {
            action: 'record_add',
            payload: { block_id: block.id, text: record.text, at: record.at },
            message: '已恢复这条记录',
          })
        },
        onDelete: deleteBlock,
        onPool: async block => {
          const done = await act('pool_add', {
            title: block.title, kind: block.kind, goal_id: block.goalId,
          }, '已放回池子')
          if (done.ok) {
            setSelectedId(null)
            await act('delete', { block_id: block.id })
          }
        },
        onRoutine: async block => {
          const added = await act('routine_add', {
            title: block.title, period: block.period, slot: block.slot, kind: block.kind,
          }, '已设为每日固定')
          if (added.ok) setSelectedId(null)
        },
        onAdd: async (day, period, slot, title, start, end) => {
          const added = await act('add', { date: day, period, slot, title, start, end }, '已排进这一块')
          if (added.ok) setAdding(null)
        },
        onAddStart: setAdding,
        onDragStart, onDrop, onDragOver, onDragLeave,
      })

      const dateText = view === 'goals'
        ? `近 13 周 · 截至 ${state.today.slice(5)}`
        : view === 'month'
          ? `${parse(cursor).getFullYear()} 年 ${parse(cursor).getMonth() + 1} 月`
          : view === 'week'
            ? `${dayLabel(range.from)} – ${dayLabel(range.to)}`
            : dayLabel(cursor)

      const main = view === 'day'
        ? h(React.Fragment, null,
          dayView,
          h(MovementBar, {
            body: state.body,
            busy,
            onDone: payload => act('body_done', payload, payload.done === false ? '已撤销' : '运动记下了'),
          }))
        : view === 'week'
          ? h(React.Fragment, null,
            h(WeekView, {
              state, start: range.from, overKey, windows,
              onSelect: (block, day) => {
                setCursor(day)
                setView('day')
                setSelectedId(block.id)
              },
              onPickSlot: (day, period, slot) => {
                setCursor(day)
                setView('day')
                setAdding(`${day}|${period}|${slot}`)
              },
              onDragStart, onDrop, onDragOver, onDragLeave,
            }))
          : view === 'goals'
            ? h(GoalView, {
              state, busy, drafting,
              onPickDay: day => {
                setCursor(day)
                setView('day')
              },
              onGoalUpdate: (payload, message) => act('goal_update', payload, message),
              onArchive: goal => act('goal_update', { goal_id: goal.id, archived: true }, '已归档目标'),
              // The goal page is a notebook: two overwritable snapshots, an
              // ordered idea shelf, and a dated timeline. It reports and undoes
              // everything INSIDE its own drawer: the page-level notice sits under
              // that drawer's mask, where a failed save would be invisible and an
              // undo button could not be clicked. Each callback resolves to `true`
              // on success, or `{ ok: false, error }` so the drawer can print the
              // REAL reason instead of a generic "再点一次".
              onSnapshot: async payload => report(await act('goal_update', payload)),
              onEntryAdd: async payload => report(await act('goal_progress', payload)),
              onEntryEdit: async payload => report(await act('goal_progress_edit', payload)),
              onEntryDelete: async payload => report(await act('goal_progress_delete', payload)),
              onEntryRestore: async step => report(await act(step.action, step.payload)),
              onIdeaAdd: async payload => report(await act('goal_idea', payload)),
              onIdeaEdit: async payload => report(await act('goal_idea_edit', payload)),
              onIdeaDelete: async payload => report(await act('goal_idea_delete', payload)),
              // Boxes: filing a goal, and managing the shelf itself. Toggling is
              // the only box write the panel does without asking, because
              // expanding a box is a view choice, not a change to the goals.
              onGoalMove: async (goalId, groupId) => {
                const moved = await act('goal_update', { goal_id: goalId, group_id: groupId }, '已移动')
                return moved.ok
              },
              onGoalOrder: async (goalId, order) => {
                const saved = await act('goal_update', { goal_id: goalId, order })
                return saved.ok
              },
              onGroupCreate: async payload => {
                const added = await act('goal_group_add', payload, '已建分类盒')
                return added.ok
              },
              onGroupUpdate: async payload => {
                const saved = await act('goal_group_update', payload, '已保存')
                return saved.ok
              },
              onGroupDelete: async group => {
                // Deleting a box keeps its goals but loses its name, glyph and
                // place, which is exactly what an accidental click would cost.
                // So the notice offers a rebuild: the box comes back and the
                // goals are filed into it again.
                const held = (state.goals ?? []).filter(goal => (goal.groupId ?? null) === group.id)
                const dropped = await act('goal_group_delete', { group_id: group.id }, '已删除盒子，目标回到页面')
                if (!dropped.ok) return false
                setNotice({
                  text: '已删除盒子，里面的目标回到页面了',
                  undo: {
                    action: 'goal_group_restore',
                    payload: {
                      group_id: group.id,
                      title: group.title,
                      icon_text: group.icon ?? '',
                      order: group.order ?? null,
                      collapsed: group.collapsed ?? null,
                      goal_ids: held.map(goal => goal.id),
                    },
                    message: '已恢复盒子',
                  },
                })
                return true
              },
              onGroupToggle: async (group, open) => {
                const saved = await act('goal_group_update', { group_id: group.id, collapsed: open === false })
                return saved.ok
              },
              onGroupOrder: async ids => {
                const saved = await act('goal_group_order', { group_ids: ids })
                return saved.ok
              },
              // Read any day's free slots on demand, so a goal can be dropped
              // weeks from now without opening that day in the calendar first.
              onLoadDay: async day => {
                try {
                  const read = await api.state(day, day)
                  const entry = read?.state?.days?.[day]
                  return entry && Array.isArray(entry.free) ? entry : null
                } catch {
                  return null
                }
              },
              // The card schedules the goal itself: one add, with the goal tag
              // already on the block, so the day never has to be opened first.
              onSchedule: async (goal, fields) => {
                const placed = await act('add', {
                  date: fields.date,
                  period: fields.period,
                  slot: fields.slot,
                  title: fields.title,
                  kind: (goal.kind ?? 'practice') === 'work' ? 'deep' : 'learn',
                  goal_id: goal.id,
                })
                if (!placed.ok) {
                  // The slot list may be stale (another tab, or the agent). Read
                  // again so the picker offers what is actually free.
                  await refresh()
                  setError('这个时段刚被占了，换一个空块再试。')
                  return false
                }
                const [from, to] = (state.windows ?? {})[`${fields.period}:${fields.slot}`] ?? []
                const named = fields.date === state.today ? '今天'
                  : fields.date === shift(state.today, 1) ? '明天' : dayLabel(fields.date)
                const when = `${named} `
                  + `${PERIOD_LABEL.get(fields.period) ?? fields.period}${from ? ` ${from}–${to}` : ''}`
                const blockId = placed.result?.block?.id
                // Naming the slot and offering an undo (and a way into that
                // block) makes an accidental placement visible and cheap to fix.
                setNotice({
                  text: `已排进${when}，目标挂好了`,
                  ...(typeof blockId === 'string'
                    ? { go: { label: '去改这块', day: fields.date, blockId } }
                    : {}),
                  undo: typeof blockId === 'string'
                    ? { action: 'delete', payload: { block_id: blockId }, message: '已撤回这个块' }
                    : null,
                })
                return true
              },
              onCreate: payload => {
                if (payload === undefined) {
                  setDrafting(true)
                  return
                }
                act('goal_add', payload, '已添加目标').then(added => {
                  if (added.ok) setDrafting(false)
                })
              },
              onCancel: () => setDrafting(false),
            })
            : h(MonthView, { state, cursor, onPick: day => { setCursor(day); setView('day') } })

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dcal-page' },
          h('div', { className: 'dcal-head' },
            h('div', { className: 'dcal-title' }, '日程'),
            h('div', { className: 'dcal-tabs' },
              [['day', '日'], ['week', '周'], ['month', '月'], ['goals', '目标']].map(([id, label]) => h('button', {
                key: id, type: 'button', className: 'dcal-tab', 'data-active': view === id,
                onClick: () => setView(id),
              }, label))),
            h('div', { className: 'dcal-nav' },
              view === 'goals'
                ? h('div', { className: 'dcal-date' }, dateText)
                : h(React.Fragment, null,
                  h('button', {
                    type: 'button', className: 'dcal-iconbtn', title: '上一段', 'aria-label': '上一段',
                    onClick: () => setCursor(current => view === 'month'
                      ? shift(monthStart(current), -1)
                      : view === 'week' ? shift(current, -7) : shift(current, -1)),
                  }, '‹'),
                  h('div', { className: 'dcal-date' }, dateText),
                  h('button', {
                    type: 'button', className: 'dcal-iconbtn', title: '下一段', 'aria-label': '下一段',
                    onClick: () => setCursor(current => view === 'month'
                      ? shift(monthEnd(current), 1)
                      : view === 'week' ? shift(current, 7) : shift(current, 1)),
                  }, '›'))),
            h('div', { className: 'dcal-spacer' }),
            view !== 'goals'
              ? h('div', { className: 'dcal-date' }, todayText)
              : null,
            view !== 'goals'
              ? h('button', { type: 'button', className: 'dcal-ghost', onClick: () => setCursor(todayString()) }, '今天')
              : null,
            h('button', {
              type: 'button', className: 'dcal-ghost', title: '待办、长期规划、固定锚点、AI 指令',
              onClick: () => {
                setAimDraft(state.body.goal ?? '')
                setDrawer(true)
              },
            }, '更多')),
          h('div', { className: 'dcal-body' },
            h('div', { className: 'dcal-main' },
              error.length > 0 ? h('div', { className: 'dcal-error' }, error) : null,
              notice !== null
                ? h('div', { className: 'dcal-notice' },
                  h('span', null, notice.text),
                  notice.go !== undefined && notice.go !== null
                    ? h('button', {
                      type: 'button', className: 'dcal-btn', 'data-quiet': true,
                      onClick: () => {
                        const target = notice.go
                        setNotice(null)
                        setCursor(target.day)
                        setView('day')
                        setSelectedId(target.blockId)
                      },
                    }, notice.go.label)
                    : null,
                  notice.undo !== null && notice.undo !== undefined
                    ? h('button', {
                      type: 'button', className: 'dcal-btn', 'data-quiet': true, onClick: runUndo,
                    }, '撤销')
                    : null,
                  h('button', {
                    type: 'button', className: 'dcal-iconbtn', title: '关闭', 'aria-label': '关闭提示',
                    onClick: () => setNotice(null),
                  }, '×'))
                : null,
              main),
            h('div', { className: 'dcal-rail' },
              h(NotesPanel, {
                notes: state.notes ?? [],
                total: state.notesTotal ?? (state.notes ?? []).length,
                goals: state.goals ?? [],
                collections: state.collections ?? [],
                busy,
                today: state.today,
                draft, setDraft,
                onAdd: async text => {
                  const added = await act('note_add', { text }, '已记下')
                  if (added.ok) setDraft('')
                },
                onTopic: fileNote,
                onNewCollection: newCollection,
                onToBacklog: toBacklog,
                onDelete: deleteNote,
              }))),
          h(Drawer, {
            closed: drawer === false,
            state,
            busy,
            poolDraft, setPoolDraft,
            onPoolAdd: async text => {
              const added = await act('pool_add', { title: text }, '已放入待办')
              if (added.ok) setPoolDraft('')
            },
            onPoolDelete: deletePool,
            onPoolTake: (item, day) => act('pool_take', { id: item.id, date: day }, `已排到 ${day}`),
            onRoutineDelete: routine => act('routine_delete', { routine_id: routine.id }, '已取消固定'),
            copied,
            onCopy: copyPrompt,
            aim: aimDraft,
            onAimChange: setAimDraft,
            onAimSave: text => act('body_goal', { text }, '长期目标已保存'),
            onClose: () => setDrawer(false),
          })))
    }

    /**
     * The sidebar slot renders this; it wires "open that block in the calendar"
     * to the layout service, the host's own way of switching main panels —
     * `selectPanel` is the same call the sidebar's panel icons make. Both the
     * service and the hand-off channel come from `apply`, because a slot
     * component never receives the plugin context.
     */
    let selectPanel = null
    let requestBlock = null

    function SidebarFocusRegistration(props) {
      return h(SidebarFocus, {
        // The host passes `{ wide }`: false means the rail is collapsed to its
        // icon column, where a full card would be clipped.
        wide: props?.wide,
        onOpenPanel: blockId => {
          if (typeof selectPanel === 'function') selectPanel(PANEL_ID)
          if (typeof blockId === 'string' && typeof requestBlock === 'function') requestBlock(blockId)
        },
      })
    }

    /**
     * The sidebar entry id and the main-panel key are the same value: the sidebar
     * renders one icon per list id and selects the main panel registered under it.
     */
    const PANEL_ID = 'calendar'

    /**
     * Hand-off from the sidebar timer to the calendar panel. The timer knows a
     * block id; the panel owns selection, so it subscribes while mounted.
     */
    const focusListeners = new Set()
    function requestFocusBlock(blockId) {
      for (const listener of focusListeners) listener(blockId)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.get('slots')
        if (slots === undefined) return
        // `layout` may not be ready at apply time, so it is resolved per call.
        selectPanel = id => {
          let layout = null
          try {
            layout = ctx.get('layout') ?? null
          } catch {
            layout = null
          }
          if (layout !== null && typeof layout.selectPanel === 'function') layout.selectPanel(id)
        }
        requestBlock = requestFocusBlock
        ctx.effect(() => slots.inject('main', () => slots.register({
          name: 'main',
          key: PANEL_ID,
        }, CalendarPage)), 'dsh-calendar: main panel')
        ctx.effect(() => slots.inject('sidebar.panellist', () => slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => '日程',
        }, PanelIcon)), 'dsh-calendar: sidebar entry')
        // The timer belongs in the sidebar footer, not the calendar panel: it has
        // to stay visible while the user works anywhere else in the app.
        // `-10` keeps it above the other footer actions (the Cordis panel badge
        // sits at the default 0) and next to the settings/account row, which is
        // the empty stretch this is meant to fill.
        //
        // Wait on the CHILD slot, never on its parent `sidebar`.
        //
        // A slot's children are declared as an atomic side effect of the entry
        // that registers into the parent, and torn down again with it. On that
        // cycle the CORE bumps and notifies each child's declaration epoch; the
        // parent's own epoch does not change. `slots.inject` reconciles on the
        // keyed slot's epoch, so a parent-keyed injection sees a stale epoch and
        // never runs again — while the teardown has already dropped the child's
        // entries. Net effect: the timer silently vanishes from the footer on
        // the first ui-sidebar remount (plugin reload, HMR, a profile patch
        // write) and only an app restart brings it back. Keying the injection to
        // `sidebar.footer.action` makes it reconcile on the slot it registers
        // into, so it comes back with that slot every time. This is the idiom
        // the host's own Cordis footer action uses for this slot.
        ctx.effect(() => slots.inject('sidebar.footer.action', () => slots.register({
          name: 'sidebar.footer.action',
          id: 'calendar-focus',
          order: -10,
        }, SidebarFocusRegistration)), 'dsh-calendar: sidebar focus timer')
      },
      // Pure helpers and the timer body, exposed so the smoke test can drive the
      // selection/formatting rules and the rail-width variants without a DOM.
      testing: { focusOf, countdownText, SidebarFocus },
    }
  },
})
