// The illustration is decorative. It never uses customer or node coordinates.
const routes = [
  "M364 273 Q288 119 247 229",
  "M364 273 Q230 172 171 321",
  "M364 273 Q426 380 312 453",
  "M364 273 Q466 169 480 292",
  "M364 273 Q410 247 428 308",
  "M247 229 Q205 296 247 375",
  "M247 229 Q148 93 154 183",
  "M247 229 Q244 125 305 201",
  "M171 321 Q219 453 312 453",
  "M305 201 Q421 105 447 195",
];
const hubs = [[364,273],[247,229],[171,321],[312,453],[480,292],[428,308],[247,375],[154,183],[305,201],[447,195]];

export function LoginOrbit() {
  return (
    <div className="pv-orbit" aria-hidden="true">
      <svg viewBox="0 0 600 600" fill="none">
        <defs>
          <radialGradient id="pv-hub"><stop stopColor="#fff7cd"/><stop offset=".2" stopColor="#ffba40" stopOpacity=".72"/><stop offset="1" stopColor="#fa7b20" stopOpacity="0"/></radialGradient>
          <linearGradient id="pv-route" x2="1" y2="1">
            <stop stopColor="#ffb043"/><stop offset=".55" stopColor="#fff8d5"/><stop offset="1" stopColor="#ffbc5c"/>
          </linearGradient>
        </defs>
        <circle cx="300" cy="300" r="211" stroke="#81cfff" opacity=".3" strokeDasharray="1 6" strokeWidth="5"/>
        <circle cx="300" cy="300" r="239" stroke="#81cfff" opacity=".17" />
        <path d="M124 384C-60 542 328 502 530 228Q610 108 479 166" stroke="#ffdb92" opacity=".55"/>
        <path d="M124 384C-60 542 328 502 530 228Q610 108 479 166" className="pv-packet" pathLength="100" stroke="#fff9d8" strokeWidth="2.4" />
        {routes.map((path,i) => (
          <g key={path}>
            <path d={path} stroke="url(#pv-route)" opacity={i < 5 ? .87 : .46} strokeWidth={i < 5 ? 1.65 : 1}/>
            <path d={path} className="pv-packet" pathLength="100" stroke="#fffde3" strokeWidth="2.7" strokeLinecap="round" style={{animationDelay: -i*.39+"s"}}/>
          </g>
        ))}
        {hubs.map(([x,y],i) => (
          <g key={x+"-"+y} transform={`translate(${x} ${y})`}>
            <circle r={i ? 16 : 32} fill="url(#pv-hub)"/>
            <circle r={i ? 4 : 7} fill="#fff8d5" stroke="#ffac33" />
            <circle r={i ? 8 : 13} stroke="#ffd679" opacity=".75"/>
            {i < 3 && <circle r="16" stroke="#ffd883" className="pv-wave" style={{animationDelay: -i*.67+"s"}}/>}
          </g>
        ))}
      </svg>
    </div>
  );
}
