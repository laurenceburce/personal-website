function Browser() {
  return (
    <>
      {Array.from({ length: 12 }, (_, i) => (
        <path key={i} opacity={0.65 - i * 0.04} strokeDasharray="1 4"
          d={`M-12 ${62 + 6 * i} C90 ${-5 + 6 * i} 114 ${170 - 5 * i} 202 92 S330 ${24 + 10 * i} 414 ${84 + i * 5}`} />
      ))}
      <g transform="rotate(-6 200 80)">
        <rect x="130" y="31" width="140" height="99" rx="10" fill="var(--art-base)" />
        <path d="M130 52H270" opacity=".6" />
        <path d="M143 42h.5m7 0h.5m7 0h.5" strokeWidth="3" />
        <path d="m182 77-14 13 14 13m36-26 14 13-14 13m-11-34-14 42" strokeWidth="3" />
      </g>
    </>
  );
}

function Messages() {
  return (
    <>
      <path strokeDasharray="3 6" d="M-5 109h88l36-36h60M254 90h53l39-39h62M75 22h30l44 44M230 102l35 35h62" />
      {[[83,109],[346,51],[75,22],[327,137]].map(([x,y]) =>
        <circle key={x} cx={x} cy={y} r="4" fill="var(--art-base)" />)}
      <path d="M145 32h72q13 0 13 13v31q0 13-13 13h-49l-23 18V89q-13 0-13-13V45q0-13 13-13Z"
        fill="var(--art-base)" />
      <path d="M151 52h56m-56 15h33" strokeWidth="3" opacity=".7" />
      <path d="M205 70h51q13 0 13 13v23q0 13-13 13v15l-19-15h-32q-13 0-13-13V83q0-13 13-13Z"
        fill="var(--art-base)" />
      <path d="M217 94h.5m13 0h.5m13 0h.5" strokeWidth="6" />
    </>
  );
}

function Reports() {
  return (
    <>
      {[27,49,41,67,88].map((h,i) => (
        <g transform={`translate(${115 + 37 * i} ${136 - h})`} key={i}>
          <path d={`M0 0l12-6 12 6v${h}l-12 6-12-6Z`} fill="currentColor" fillOpacity=".16"/>
          <path d={`M0 0l12 6 12-6M12 6v${h}`} opacity=".65" />
        </g>
      ))}
      <path d="M-12 122h57l55-45 31 4 33-23 35 4 34-25 49-13 34 17 33-12h70" strokeWidth="1.8" />
      {[[100,77],[164,58],[199,62],[282,24]].map(([x,y]) =>
        <circle key={x} cx={x} cy={y} r="3.6" fill="var(--art-base)" />)}
    </>
  );
}

function Sensor() {
  return (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <path key={i} opacity={0.72 - i * 0.075}
          d={`M-4 ${112+i*7} Q66 ${62+i*7} 149 ${104+i*6} T300 ${103+i*8} Q360 ${78+i*6} 410 ${119+i*7}`} />
      ))}
      <path d="M199 128V76m0 28c0-32 13-46 49-45 0 28-15 45-49 45Zm0 8c0-25-11-41-44-41 0 28 19 41 44 41Z" fill="var(--art-base)" strokeWidth="2" />
      <path d="M199 104l29-29m-29 37-26-26M189 53q10-10 20 0m-29-9q19-18 38 0m-47-9q28-26 56 0" strokeWidth="2.4" />
      <circle cx="199" cy="62" r="2.8" fill="currentColor" />
    </>
  );
}

const artwork = { browser: Browser, messages: Messages, reports: Reports, sensor: Sensor };

export default function ProjectArt({ icon }) {
  const Drawing = artwork[icon];
  return (
    <div className={`project-art art-${icon}`} aria-hidden="true">
      <svg viewBox="0 0 400 160" preserveAspectRatio="xMidYMid slice" fill="none" stroke="currentColor"
        strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5">
        {Drawing && <Drawing />}
      </svg>
    </div>
  );
}
