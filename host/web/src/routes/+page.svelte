<script lang="ts">
  import ControlRoom from "$lib/ControlRoom.svelte";
  import { quitApp } from "$lib/rpc";
</script>

<svelte:head>
  <meta name="description" content="Local control room for Eyepiece PC streaming." />
</svelte:head>

<ControlRoom storage={localStorage} copy={(text) => navigator.clipboard.writeText(text)} standalone={{ quit: quitApp }} />
