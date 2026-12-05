<script lang="ts">
  import { SPRITES, type SpriteId } from './sprites'

  interface Props {
    id: SpriteId
    /** 1 ドットを何倍にするか（--sprite-pixel-size に対する倍率） */
    scale?: number
  }

  let { id, scale = 1 }: Props = $props()

  const sprite = $derived(SPRITES[id])

  interface Run {
    x: number
    y: number
    width: number
    color: string
  }

  // 同じ色が横に続くところは 1 つの rect にまとめて、DOM の数を抑える
  function runsOf(grid: readonly string[], palette: readonly string[]): Run[] {
    const runs: Run[] = []
    grid.forEach((row, y) => {
      let x = 0
      while (x < row.length) {
        const cell = row[x]!
        const color = cell === '.' ? undefined : palette[Number(cell) - 1]
        let end = x + 1
        while (end < row.length && row[end] === cell) end++
        if (color) runs.push({ x, y, width: end - x, color })
        x = end
      }
    })
    return runs
  }

  const size = $derived(sprite.kind === 'pixels' ? { width: sprite.grid[0]!.length, height: sprite.grid.length } : sprite)
  const runs = $derived(sprite.kind === 'pixels' ? runsOf(sprite.grid, sprite.palette) : [])
  const cssSize = (dots: number) => `calc(${dots * scale} * var(--sprite-pixel-size))`
</script>

{#if sprite.kind === 'pixels'}
  <svg
    class="sprite"
    viewBox="0 0 {size.width} {size.height}"
    style:width={cssSize(size.width)}
    style:height={cssSize(size.height)}
    shape-rendering="crispEdges"
    aria-hidden="true"
    data-sprite={id}
  >
    {#each runs as run, index (index)}
      <rect x={run.x} y={run.y} width={run.width} height="1" fill={run.color} />
    {/each}
  </svg>
{:else}
  <img
    class="sprite"
    src={sprite.src}
    alt=""
    style:width={cssSize(size.width)}
    style:height={cssSize(size.height)}
    data-sprite={id}
  />
{/if}

<style>
  .sprite {
    display: block;
    image-rendering: pixelated;
  }
</style>
