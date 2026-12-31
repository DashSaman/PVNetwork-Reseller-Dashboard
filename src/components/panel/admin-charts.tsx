"use client";

import { useId, useState } from "react";
import { ChartNoAxesColumn, ChartSpline } from "lucide-react";
import {
  ResponsiveContainer, ComposedChart, Area, Bar, Line, CartesianGrid, ReferenceLine, Tooltip, XAxis, YAxis,
} from "recharts";
import { displayCalendar, displayDirection, displayLocale, translate as uiText, useLanguage } from "./language";
import { Breakdown, Ranks } from "./chart-elements";
import { faNum } from "./shared";

export function GrowthChart({rows}: {rows: {date:string;count:number;label?:string}[]}) {
  useLanguage();
  const id = useId().replace(/:/g,"");
  const [days,setDays] = useState(14);
  const [bars,setBars] = useState(false);
  const day = new Intl.DateTimeFormat(displayLocale(), {
    calendar: displayCalendar(), month: "short", day: "numeric", timeZone: "UTC",
  });
  const dated = rows.slice(-14).map(row=>{
    const time = Date.parse(row.date);
    return {...row,label:Number.isFinite(time) ? day.format(time) : row.label};
  });
  const compare = days === 7 && dated.length === 14;
  const series = dated.slice(-days).map((r,i)=>({
    ...r, previous:compare ? dated[i].count : undefined, previousDay:compare ? dated[i].label : undefined,
  }));
  const previousTotal = series.reduce((n,r)=>n+(r.previous ?? 0),0);
  const total = series.reduce((n,r)=>n+r.count,0);
  const avg = total / (series.length || 1);
  const peak = Math.max(0,...series.map(r=>r.count));
  return <div className="pv-insight pv-growth">
    <div className="pv-plot-tools">
      <div className="pv-day-total"><strong>{faNum(total)}</strong>{uiText("کاربر جدید")}</div>
      <div className="pv-switches">
        {[7,14].map(n=><button type="button" aria-pressed={days===n} key={n}
          onClick={()=>setDays(n)}>{uiText("{0} روز",faNum(n))}</button>)}
      </div>
      <div className="pv-switches">
        <button type="button" title={uiText("نمودار خطی")} aria-label={uiText("نمودار خطی")} aria-pressed={!bars} onClick={()=>setBars(false)}><ChartSpline size={17}/></button>
        <button type="button" title={uiText("نمودار ستونی")} aria-label={uiText("نمودار ستونی")} aria-pressed={bars} onClick={()=>setBars(true)}><ChartNoAxesColumn size={17}/></button>
      </div>
    </div>
    <div className="pv-canvas" dir="ltr" key={days+"-"+bars}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart accessibilityLayer data={series} margin={{top:15,right:13,bottom:3,left:0}}>
          <defs>
            <linearGradient id={id+"stroke"}>
              <stop stopColor="var(--plot-2)"/><stop offset=".46" stopColor="var(--plot-0)"/><stop offset="1" stopColor="var(--plot-1)"/>
            </linearGradient>
            <linearGradient id={id+"shade"} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="var(--plot-0)" stopOpacity=".4"/><stop offset=".96" stopColor="var(--plot-0)" stopOpacity=".015"/>
            </linearGradient>
            <linearGradient id={id+"bar"} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="var(--plot-1)"/><stop offset="1" stopColor="var(--plot-0)" stopOpacity=".65"/>
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--grid-line)" strokeDasharray="3 5"/>
          <XAxis dataKey="label" axisLine={false} tickLine={false} tickMargin={10} minTickGap={14} interval="preserveStartEnd" tick={{fill:"var(--muted-foreground)",fontSize:11}}/>
          <YAxis width={32} tickFormatter={faNum} tickCount={5} domain={[0,Math.max(1,peak,...series.map(r=>r.previous ?? 0))]} axisLine={false} tickLine={false} allowDecimals={false} tick={{fill:"var(--muted-foreground)",fontSize:11}}/>
          <Tooltip isAnimationActive={false} cursor={{stroke:"var(--plot-0)",strokeDasharray:"4 3",fill:"var(--muted)"}} content={({active,payload,label})=>active && payload?.length ?
            <div className="pv-tip" dir={displayDirection()}>
              <b>{label} · {faNum(payload[0].payload.count)} {uiText("کاربر جدید")}</b>
              {compare && <span>{payload[0].payload.previousDay} · {faNum(payload[0].payload.previous)} {uiText("کاربر جدید")}</span>}
            </div> : null}/>
          {avg>0 && <ReferenceLine y={avg} stroke="var(--plot-4)" strokeDasharray="5 5" />}
          {bars ? <Bar dataKey="count" fill={`url(#${id}bar)`} maxBarSize={33} radius={[6,6,0,0]} isAnimationActive={false}/> :
            <Area type="monotone" dataKey="count" stroke={`url(#${id}stroke)`} strokeWidth={3.5} fill={`url(#${id}shade)`} isAnimationActive={false}
              activeDot={{fill:"var(--plot-0)",stroke:"var(--card)",strokeWidth:3,r:6}}
              dot={({cx,cy,index})=>index===series.length-1 ?
                <g key={index} transform={`translate(${cx} ${cy})`}><circle className="pv-beacon" r="10" fill="var(--plot-1)" opacity=".23"/><circle r="5" stroke="var(--card)" strokeWidth="2" fill="var(--plot-1)"/></g> :
                <circle key={index} cx={cx} cy={cy} r="2.7" fill="var(--card)" stroke="var(--plot-0)" strokeWidth="1.8"/>}
            />}
          {compare && <Line type="monotone" dataKey="previous" dot={false} activeDot={{r:4}} isAnimationActive={false}
            stroke="var(--plot-5)" strokeWidth={2} strokeDasharray="5 5"/>}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    <div className="pv-summary">
      <span>{uiText("میانگین روزانه")} <b>{faNum(Math.round(avg*10)/10)}</b></span>
      <span>{uiText("بیشترین در یک روز")} <b>{faNum(peak)}</b></span>
      {compare && <span className="pv-previous">{uiText("۷ روز پیش از این بازه")} <b>{faNum(previousTotal)}</b></span>}
    </div>
    <ul className="sr-only">{series.map(row=><li key={row.date}>{row.label} {faNum(row.count)} {compare && row.previous !== undefined && `${row.previousDay} ${faNum(row.previous)}`}</li>)}</ul>
  </div>;
}

export function DistributionChart({rows}: {rows: {tag:string;usedGB:number}[]}) {
  return <Breakdown unit="GB" items={rows.map(r=>({label:r.tag,value:r.usedGB}))}/>;
}

export function SellerChart({rows}: {rows: {name:string;users:number}[]}) {
  return <Ranks items={rows.map(r=>({label:r.name,value:r.users}))}/>;
}

export function LocationsChart({rows}: {rows: {tag:string;users:number}[]}) {
  return <Ranks items={rows.map(r=>({label:r.tag,value:r.users}))}/>;
}
