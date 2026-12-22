<script lang="ts">
  import ControlRoom from "$lib/ControlRoom.svelte";
  import { pickVideoFile, quitApp } from "$lib/rpc";
</script>

<svelte:head>
  <meta name="description" content="Local control room for Eyepiece PC streaming." />
</svelte:head>

<ControlRoom storage={localStorage} copy={(text) => navigator.clipboard.writeText(text)} standalone={{ pickVideoFile, quit: quitApp }} />
