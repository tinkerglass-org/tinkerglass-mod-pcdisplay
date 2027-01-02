<script lang="ts">
  /** A modal question with a confirm and a cancel button; `open` shows it. */
  let {
    open = $bindable(false),
    title,
    message,
    confirmLabel,
    onConfirm,
  }: {
    open: boolean;
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } = $props();

  const uid = $props.id();
  const titleId = `${uid}-title`;
  let dialog: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });

  function confirm() {
    open = false;
    onConfirm();
  }
</script>

<dialog bind:this={dialog} aria-labelledby={titleId} onclose={() => (open = false)}>
  <h2 id={titleId}>{title}</h2>
  <p>{message}</p>
  <div class="actions">
    <button class="secondary" onclick={() => (open = false)}>Cancel</button>
    <button class="primary danger" onclick={confirm}>{confirmLabel}</button>
  </div>
</dialog>

<style>
  dialog {
    max-width: min(440px, calc(100vw - 32px));
    padding: 22px;
    border: 1px solid var(--ep-line-strong);
    border-radius: var(--ep-r);
    background: var(--ep-surface);
    color: var(--ep-ink);
  }
  dialog::backdrop {
    background: #000000a0;
  }
  h2 {
    margin: 0 0 8px;
    font-size: 17px;
  }
  p {
    margin: 0 0 18px;
    color: var(--ep-muted);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .danger,
  .danger:not(:disabled):hover {
    background: var(--ep-bad);
    color: var(--ep-surface);
  }
</style>
