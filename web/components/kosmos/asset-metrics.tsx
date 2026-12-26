"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { date, type Metrics } from "./api";
import { TimeChart } from "./chart-widget";
import { Fields, Panel, State } from "./shared";
import { buildAssetMetricCharts } from "./asset-metrics-series";

const percentage = (value?: number | null) => (value == null ? "—" : value.toFixed(1) + "%");
const network = (value?: number | null) => (value == null ? "—" : (value / 1_000_000).toFixed(2) + " Mb/s");

export function AssetMetricsPanel({ metrics }: { metrics: Metrics[] }) {
  const [showTable, setShowTable] = useState(false);
  const summary = useMemo(() => buildAssetMetricCharts(metrics), [metrics]);
  const hasCharts = Boolean(summary.utilization || summary.network);

  if (!summary.latest) {
    return (
      <Panel title="Latest metrics">
        <State>No metric samples received.</State>
      </Panel>
    );
  }

  return (
    <Panel
      title="Metrics & history"
      action={
        <div className="actions">
          <span className="muted">
            {summary.sampleCount} {summary.sampleCount === 1 ? "sample" : "samples"}
          </span>
          {hasCharts && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-pressed={showTable}
              onClick={() => setShowTable(value => !value)}
            >
              {showTable ? "Charts" : "Table"}
            </Button>
          )}
        </div>
      }
    >
      <div className="stack">
        <p className="muted">Up to 100 most recent metric samples returned for this asset.</p>
        <Fields
          entries={[
            ["Sample time", date(summary.latest.occurredAt)],
            ["CPU", percentage(summary.latest.cpu)],
            ["RAM", percentage(summary.latest.ram)],
            ["Disk", percentage(summary.latest.disk)],
            ["Network", network(summary.latest.networkBps)],
          ]}
        />

        {showTable ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Sample time</th>
                  <th scope="col">CPU</th>
                  <th scope="col">RAM</th>
                  <th scope="col">Disk</th>
                  <th scope="col">Network</th>
                </tr>
              </thead>
              <tbody>
                {metrics.slice(0, 50).map((sample, index) => (
                  <tr key={sample.occurredAt + ":" + index}>
                    <td>{date(sample.occurredAt)}</td>
                    <td>{percentage(sample.cpu)}</td>
                    <td>{percentage(sample.ram)}</td>
                    <td>{percentage(sample.disk)}</td>
                    <td>{network(sample.networkBps)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          hasCharts && (
            <div className="impact-charts">
              {summary.utilization && (
                <Panel title="CPU, RAM & disk history">
                  <TimeChart
                    data={summary.utilization}
                    display="line"
                    gaps
                    unit="%"
                    fixedPercentage
                    title="Asset CPU, RAM and disk utilization history"
                  />
                </Panel>
              )}
              {summary.network && (
                <Panel title="Network throughput history">
                  <TimeChart
                    data={summary.network}
                    display="area"
                    gaps
                    unit="Mb/s"
                    fixedPercentage={false}
                    title="Asset network throughput history"
                  />
                </Panel>
              )}
            </div>
          )
        )}
      </div>
    </Panel>
  );
}
