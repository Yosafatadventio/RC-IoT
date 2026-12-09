import { CartesianGrid, Legend, Line, LineChart, ReferenceArea, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { Sample } from "../lib/types";

export interface ChartLine {
  key: keyof Sample;
  name: string;
  color: string;
}

export interface ChartWindow {
  xMin: number;
  xMax: number;
  ticks: number[];
  yMax: number;
}

const AXIS = "#64748b";
const TICK = "#94a3b8";

/** Grafik RPM vs waktu: garis setpoint putus-putus + satu atau beberapa encoder */
export function RpmChart({
  data,
  win,
  lines,
  band,
  legend = false,
  compact = false,
}: {
  data: Sample[];
  win: ChartWindow;
  lines: ChartLine[];
  band: { y1: number; y2: number } | null;
  legend?: boolean;
  compact?: boolean;
}) {
  const fontSize = compact ? 11 : 13;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 6, right: 14, bottom: 0, left: compact ? -14 : 0 }}>
        <CartesianGrid stroke="rgba(148,163,184,0.10)" strokeDasharray="3 4" />
        {band && <ReferenceArea y1={band.y1} y2={band.y2} fill="#38bdf8" fillOpacity={0.08} ifOverflow="hidden" />}
        <XAxis
          dataKey="time"
          type="number"
          domain={[win.xMin, win.xMax]}
          ticks={compact ? win.ticks.filter((t) => t % 4 === 0) : win.ticks}
          allowDataOverflow
          tickFormatter={(v: number) => `${v.toFixed(0)}s`}
          stroke={AXIS}
          strokeWidth={2}
          tick={{ fill: TICK, fontSize }}
        />
        <YAxis
          domain={[0, win.yMax]}
          allowDataOverflow
          stroke={AXIS}
          strokeWidth={2}
          tick={{ fill: TICK, fontSize }}
          width={56}
          label={
            compact
              ? undefined
              : { value: "RPM", angle: -90, position: "insideLeft", fill: TICK, offset: 12 }
          }
        />
        {legend && <Legend verticalAlign="top" height={28} wrapperStyle={{ fontSize: 13 }} itemSorter={null} />}
        <Line
          type="stepAfter"
          dataKey="sp"
          name="Setpoint"
          stroke="#e2e8f0"
          strokeDasharray="6 4"
          strokeWidth={compact ? 1.5 : 2}
          dot={false}
          isAnimationActive={false}
        />
        {lines.map((l) => (
          <Line
            key={l.key}
            type="monotone"
            dataKey={l.key}
            name={l.name}
            stroke={l.color}
            strokeWidth={compact ? 2 : 2.2}
            dot={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
