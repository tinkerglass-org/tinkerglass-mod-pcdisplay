<script lang="ts">
  import { titleCase } from "../panel-model";

  let {
    workerStatus,
    phase,
    connected,
    desiredRunning,
    noConnect,
    compact = false,
  }: {
    workerStatus: string;
    phase: string;
    connected: boolean;
    desiredRunning: boolean;
    noConnect: boolean;
    /** only the goggles' link: the panel shows the worker and the phase itself */
    compact?: boolean;
  } = $props();

  const workerConnected = $derived(workerStatus === "connected");
  const workerPending = $derived(["starting", "running", "connecting"].includes(workerStatus));
  const workerLabel = $derived(
    workerConnected
      ? "Connected"
      : workerPending
        ? "Connecting"
        : workerStatus === "disconnected"
          ? "Disconnected"
          : "Error",
  );
  const linkExpected = $derived(workerConnected && !connected && desiredRunning && !noConnect);
</script>

<div class="top-actions" aria-label="Session Status">
  {#if !compact}<span
    class="status"
    class:live={workerConnected}
    class:pending={workerPending}
    class:problem={!workerConnected && !workerPending}
    title={workerStatus}><i></i>Worker: {workerLabel}</span
  >{/if}
  <span
    class="status"
    class:live={workerConnected && connected}
    class:pending={linkExpected && phase === "starting"}
    class:problem={linkExpected && phase !== "starting"}
    ><i></i>Link: {!workerConnected ? "Unknown" : connected ? "Connected" : "Not Connected"}</span
  >
  {#if !compact}<span
    class="status"
    class:live={workerConnected && phase === "running"}
    class:pending={workerConnected && (phase === "starting" || phase === "stopping")}
    ><i></i>{workerConnected ? titleCase(phase) : "Unknown"}</span
  >{/if}
</div>

<style>
  .top-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--ep-inset);
    color: var(--ep-muted);
    font-size: 12.5px;
    font-weight: 650;
    line-height: 1.3;
    white-space: nowrap;
  }
  .status i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
  }
  .status.live {
    background: var(--ep-ok-soft);
    color: var(--ep-ok);
  }
  .status.pending {
    background: var(--ep-warn-soft);
    color: var(--ep-warn);
  }
  .status.problem {
    background: var(--ep-bad-soft);
    color: var(--ep-bad);
  }
</style>
