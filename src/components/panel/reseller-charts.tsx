"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownLeft, ArrowUpRight, Pause, Play } from "lucide-react";
import { displayDirection, displayLocale, translate as uiText, useLanguage } from "./language";
import { faNum } from "./shared";
import { Breakdown, Ranks } from "./chart-elements";

export function StatusChart({rows}: {rows: {name:string;value:number}[]}) {
  useLanguage();
  return <Breakdown items={rows.map(r=>({
    label:uiText(r.name), value:r.value,
    color:r.name==="فعال" ? "var(--plot-1)" : r.name==="منقضی/پر" ? "var(--plot-3)" : "var(--plot-5)",
  }))}/>;
}

export function TrafficChart({rows}: {rows: {tag:string;usedGB:number}[]}) {
  return <Ranks unit="GB" items={rows.map(r=>({label:r.tag,value:r.usedGB}))}/>;
}

export type SpeedSample = {at:number; up:number; down:number};

function speed(bps:number) {
  if (bps >= 1048576) return `${faNum(Math.round(bps/1048576*10)/10)} MB/s`;
  if (bps >= 1024) return `${faNum(Math.round(bps/1024))} KB/s`;
  return `${faNum(bps)} B/s`;
}

const query = "(prefers-reduced-motion: no-preference)";
function watchMotion(notify:()=>void) {
  const match = window.matchMedia(query);
  match.addEventListener("change",notify);
  return ()=>match.removeEventListener("change",notify);
}
export function SpeedChart({samples}: {samples:SpeedSample[]}) {
  useLanguage();
  const id = useId().replace(/:/g,"");
  const [solo,setSolo] = useState<"up"|"down"|null>(null);
  const animate = useSyncExternalStore(watchMotion,()=>window.matchMedia(query).matches,()=>false);
  const [frozen,setFrozen] = useState<SpeedSample[] | null>(null);
  const windowData = frozen ?? samples;
  const latest = windowData.at(-1);
  if (!latest) return null;
  const span = Math.max(12000, latest.at - windowData[0].at);
  const keys = ["down","up"] as const;
  const labels = {up:uiText("آپلود"),down:uiText("دانلود")};
  const ink = {up:"var(--plot-2)",down:"var(--plot-1)"};
  const clock = new Intl.DateTimeFormat(displayLocale(), { hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit" });
  const peak = (k: "up" | "down") => Math.max(...windowData.map(s=>s[k]));
  return <div className="pv-insight pv-speed" data-paused={!!frozen}>
    <div className="pv-speed-toggles">
      {keys.map(k=><button type="button" key={k} aria-pressed={!solo || k===solo}
        onClick={()=>setSolo(solo ? null : k==="up" ? "down" : "up")}>
        <span style={{color:ink[k]}}>{k==="up" ? <ArrowUpRight size={19}/> : <ArrowDownLeft size={19}/>}</span>
        {labels[k]} <b dir="ltr">{speed(latest[k])}</b>
      </button>)}
      <time dateTime={new Date(latest.at).toISOString()}>{frozen ? uiText("توقف روی نمونهٔ") : uiText("آخرین دریافت")} <bdi>{clock.format(latest.at)}</bdi></time>
      <button className="pv-freeze" type="button" onClick={()=>setFrozen(frozen ? null : samples)}>
        {frozen ? <Play size={14}/> : <Pause size={14}/>}
        {frozen ? uiText("ادامهٔ نمایش زنده") : uiText("توقف نمودار")}
      </button>
    </div>
    <div className="pv-canvas" dir="ltr">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart accessibilityLayer data={windowData} margin={{top:15,right:30,bottom:3,left:0}}>
          <defs>{keys.map(k=><linearGradient key={k} id={id+k} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor={ink[k]} stopOpacity=".33"/><stop offset="1" stopColor={ink[k]} stopOpacity=".015"/>
          </linearGradient>)}</defs>
          <CartesianGrid vertical={false} stroke="var(--grid-line)" strokeDasharray="3 5"/>
          <XAxis type="number" domain={[latest.at-span,latest.at]} ticks={[4,3,2,1,0].map(t=>latest.at-Math.round(t*span/4))}
            tickFormatter={at=>clock.format(at)} dataKey="at" axisLine={false} tickLine={false} tickMargin={10}
            interval="preserveStartEnd" minTickGap={20} tick={{fontSize:10,fill:"var(--muted-foreground)"}}/>
          <YAxis width={72} domain={[0,(max:number)=>Math.max(1,max*1.12)]} tickFormatter={speed} tickCount={4}
            axisLine={false} tickLine={false} tick={{fontSize:10,fill:"var(--muted-foreground)"}}/>
          <Tooltip isAnimationActive={false} cursor={{stroke:"var(--muted-foreground)",strokeDasharray:"3 4"}}
            content={({active,payload,label})=>active && payload?.length ? <div className="pv-tip" dir={displayDirection()}>
              <span>{clock.format(Number(label))}</span>
              {payload.map(p=><b key={String(p.dataKey)}>{p.name} <bdi dir="ltr">{speed(Number(p.value))}</bdi></b>)}
            </div> : null}/>
          {keys.map(k=>solo && k!==solo ? null :
            <Area key={k} type="monotone" dataKey={k} name={labels[k]} stroke={ink[k]} strokeWidth={2.8}
              fill={`url(#${id+k})`} strokeDasharray={k==="up" ? "7 3" : undefined} isAnimationActive={animate && !frozen && windowData.length>1} animationDuration={430} animationEasing="ease-out"
              activeDot={{fill:ink[k],r:5}} dot={({cx,cy,index})=>index===windowData.length-1 ?
                <g key={index} transform={`translate(${cx} ${cy})`}><circle className="pv-beacon" fill={ink[k]} opacity=".22" r="9"/><circle fill={ink[k]} stroke="var(--card)" strokeWidth="2" r="5"/></g> : <g key={index}/>}/>)}
        </AreaChart>
      </ResponsiveContainer>
      {windowData.length===1 && <span className="pv-warmup">{uiText("در انتظار نمونهٔ بعدی")}</span>}
    </div>
    <div className="pv-summary pv-peak">
      {keys.map(k=><span key={k}>{uiText("اوج {0}",labels[k])} <b dir="ltr">{speed(peak(k))}</b></span>)}
    </div>
  </div>;
}
