"use client";

import { useState } from "react";
import { displayLocale, translate as uiText, useLanguage } from "./language";
import { faNum } from "./shared";

export type Slice = { label: string; value: number; color?: string };
const color = (i: number) => `var(--plot-${i % 6})`;
const sane = (item: Slice) => Number.isFinite(item.value) && item.value >= 0;
const amount = (n: number) => n.toLocaleString(displayLocale(), {maximumFractionDigits: 2});
const percent = (n: number) => n.toLocaleString(displayLocale(), { style: "percent", maximumFractionDigits: 1 });

export function Breakdown({items, unit = ""}: {items: Slice[]; unit?: string}) {
  useLanguage();
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const rows = items.filter(sane).filter(s=>s.value > 0).sort((a,b)=>b.value-a.value);
  const total = rows.reduce((v,s)=>v+s.value,0);
  if (!total) return <p className="text-sm text-muted-foreground py-16 text-center">{uiText("داده مصرفی موجود نیست")}</p>;
  const slices = rows.length > 5 ? [...rows.slice(0,4), {
    label: uiText("سایر"), value: rows.slice(4).reduce((v,s)=>v+s.value,0),
  }] : rows;
  // Keep the focus and color tied to the same location when ranks change.
  const ids = slices.map((s,i)=>s.label+"#"+slices.slice(0,i).filter(t=>t.label===s.label).length);
  const ordered = [...ids].sort();
  const swatch = (i:number) => slices[i].color || color(ordered.indexOf(ids[i]));
  const index = ids.findIndex(id=>id===(hover ?? picked));
  const active = slices[index];

  return <div className="pv-insight pv-breakdown">
    <div className="pv-wheel">
      <svg viewBox="0 0 200 200" fill="none" aria-hidden="true">
        <circle cx="100" cy="100" r="95" stroke="var(--muted-foreground)" opacity=".34" strokeDasharray=".7 5.27" strokeWidth="3" />
        <g transform="rotate(-90 100 100)">
          {slices.map((s,i)=>{
            const offset = slices.slice(0,i).reduce((v,t)=>v+t.value,0) / total * 100;
            const size = s.value / total * 100;
            const inset = slices.length > 1 ? Math.min(.38,size/9) : 0;
            return <circle key={ids[i]} cx="100" cy="100" r="77" pathLength="100"
              stroke={swatch(i)} strokeWidth={active && i===index ? 29 : 21}
              strokeDasharray={`${size-2*inset} 100`} strokeDashoffset={-offset-inset}
              opacity={!active || i===index ? 1 : .35}
              onMouseEnter={()=>setHover(ids[i])} onMouseLeave={()=>setHover(null)}
              onClick={()=>setPicked(ids[i]===picked ? null : ids[i])} />;
          })}
        </g>
      </svg>
      <div>
        <span>{active ? percent(active.value / total) : uiText("مجموع")}</span>
        <b dir="ltr">{amount(active?.value ?? total)}</b>
        {unit && <span>{unit}</span>}
      </div>
    </div>
    <div className="pv-slices">
      {slices.map((s,i)=><button type="button" key={ids[i]} aria-pressed={ids[i]===picked}
        onMouseEnter={()=>setHover(ids[i])} onMouseLeave={()=>setHover(null)}
        onFocus={()=>setHover(ids[i])} onBlur={()=>setHover(null)}
        onClick={()=>{setHover(null);setPicked(ids[i]===picked ? null : ids[i]);}}
        onKeyDown={e=>{if(e.key==="Escape"){setHover(null);setPicked(null);}}}
        data-highlight={i===index} title={s.label}>
        <i style={{background:swatch(i)}}/>
        <bdi>{s.label}</bdi>
        <strong dir="ltr">{amount(s.value)} {unit}</strong>
        <span>{percent(s.value/total)}</span>
      </button>)}
    </div>
  </div>;
}

export function Ranks({items,unit=""}: {items: Slice[]; unit?:string}) {
  useLanguage();
  const [all,setAll] = useState(false);
  const sorted = items.filter(sane).sort((a,b)=>b.value-a.value);
  const largest = sorted[0]?.value || 1;
  return <div className="pv-insight pv-ranks">
    <ol>{sorted.slice(0,all ? undefined : 5).map((s,i)=><li key={i}>
      <span>{faNum(i+1)}</span>
      <div><bdi>{s.label}</bdi><strong dir="ltr">{amount(s.value)} {unit}</strong></div>
      <div className="pv-rank-fill"><i style={{width:s.value/largest*100+"%", background:`linear-gradient(95deg,${color(i)},color-mix(in srgb,${color(i)} 55%,var(--plot-1)))`}}/></div>
    </li>)}</ol>
    {sorted.length>5 && <button type="button" aria-expanded={all} onClick={()=>setAll(!all)}>
      {all ? uiText("نمایش کمتر") : uiText("نمایش همه ({0})",faNum(sorted.length))}
    </button>}
  </div>;
}
