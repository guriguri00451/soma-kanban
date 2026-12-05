<script lang="ts">
  import { untrack } from 'svelte'
  import { projectColor } from '../board/project-color'
  import type { Stores } from '../../lib/stores'
  import {
    buildDefeatedTasks,
    buildEnemies,
    buildParty,
    characterAssignments,
    PARTY_STATE_LABELS,
    paginate,
    type Enemy,
  } from './battle-model'
  import { describeEvent, diffSnapshots, takeSnapshot, type BattleSnapshot } from './battle-events'
  import MessageWindow, { type BattleMessage } from './MessageWindow.svelte'
  import Sprite from './Sprite.svelte'
  import { heroSpriteIdFor, minionSpriteIdFor } from './sprites'

  interface Props {
    stores: Stores
    /** たたかう: ターミナルパネル */
    onFight: (taskId: string) => void
    /** しらべる: タスクの編集 */
    onInspect: (taskId: string) => void
    /** どうぐ > レビュー */
    onReview: (taskId: string) => void
    /** どうぐ > プレイ */
    onPlay: (taskId: string) => void
    /** しょうかん: 新規タスク */
    onSummon: () => void
    /** にげる: カンバンへ戻る */
    onFlee: () => void
  }

  let { stores, onFight, onInspect, onReview, onPlay, onSummon, onFlee }: Props = $props()

  const MESSAGE_LOG_LIMIT = 50
  const BOSS_SCALE = 1.5

  const projects = $derived(stores.projects.activeItems)
  // 「すべて」タブは無いので、未選択（null）のときは先頭のプロジェクトを戦場にする
  const project = $derived(projects.find((entry) => entry.id === stores.projects.selectedProjectId) ?? projects[0])

  let selectedTaskId = $state<string | null>(null)
  let requestedPage = $state(0)
  let isItemMenuOpen = $state(false)
  let messages = $state<BattleMessage[]>([])
  let nextMessageId = 0

  const enemies = $derived(project ? buildEnemies(stores.tasks.items, project.id) : [])
  const enemyPage = $derived(paginate(enemies, requestedPage))
  const defeated = $derived(project ? buildDefeatedTasks(stores.tasks.items, project.id) : [])
  const party = $derived(project ? buildParty(stores.tasks.items, stores.sessions.items, project.id) : [])
  const selectedEnemy = $derived(enemies.find((enemy) => enemy.task.id === selectedTaskId))

  const projectTaskIds = $derived(new Set(stores.tasks.items.filter((task) => task.projectId === project?.id).map((task) => task.id)))
  // buildParty と同じ集合で割り当てて、メッセージ中のキャラ名と画面のキャラを一致させる
  const characters = $derived(
    characterAssignments(stores.sessions.items.filter((session) => projectTaskIds.has(session.taskId)).map((session) => session.id)),
  )

  // $effect の中から呼ばれるので、messages を読んで自分を再実行しないよう untrack する
  function say(text: string, isReply = false): void {
    untrack(() => {
      messages = [...messages, { id: nextMessageId++, text, isReply }].slice(-MESSAGE_LOG_LIMIT)
    })
  }

  const titleOf = (taskId: string) => stores.tasks.items.find((task) => task.id === taskId)?.title

  // 戦場（プロジェクト）が変わったら選択とページを捨てて、登場の一文を出す
  let announcedProjectId: string | undefined
  $effect(() => {
    const projectId = project?.id
    if (projectId === announcedProjectId) return
    announcedProjectId = projectId
    selectedTaskId = null
    requestedPage = 0
    isItemMenuOpen = false
    if (project) say(`${project.name}の せんじょうに たどりついた！`)
  })

  // タスクの列移動とセッションの状態変化を、メッセージにして流す。初回は比較元が無いので何も出さない
  let previousSnapshot: BattleSnapshot | undefined
  $effect(() => {
    const snapshot = takeSnapshot(stores.tasks.items, stores.sessions.items)
    const before = previousSnapshot
    previousSnapshot = snapshot
    if (!before) return
    for (const event of diffSnapshots(before, snapshot)) {
      if (!projectTaskIds.has(event.taskId)) continue
      say(describeEvent(event, { titleOf, nameOf: (sessionId) => characters.get(sessionId)?.name }))
    }
  })

  function selectEnemy(enemy: Enemy): void {
    selectedTaskId = enemy.task.id
    isItemMenuOpen = false
    say(`${enemy.task.title}に ねらいを さだめた！`, true)
  }

  /** てきを選んでいないときのコマンドは、何も起きずに黙るのではなくメッセージで促す */
  function withTarget(action: (taskId: string) => void): void {
    if (!selectedEnemy) {
      say('まず たたかう あいてを えらんでね', true)
      return
    }
    isItemMenuOpen = false
    action(selectedEnemy.task.id)
  }

  function openItemMenu(): void {
    if (!selectedEnemy) {
      say('まず たたかう あいてを えらんでね', true)
      return
    }
    isItemMenuOpen = true
  }

  function flee(): void {
    say('うまく にげきれた！', true)
    onFlee()
  }
</script>

<section class="battle" aria-label="バトル画面">
  <nav class="tabs" aria-label="戦場（プロジェクト）">
    <div role="tablist" class="tablist">
      {#each projects as entry (entry.id)}
        <button
          type="button"
          role="tab"
          class="tab"
          style:--tab-color={projectColor(entry.id)}
          aria-selected={entry.id === project?.id}
          onclick={() => stores.projects.select(entry.id)}
        >
          <span class="dot" aria-hidden="true"></span>{entry.name}
        </button>
      {/each}
    </div>
  </nav>

  <div class="field">
    {#if !project}
      <p class="empty">せんじょうが ない。プロジェクトを ついかしてね</p>
    {:else}
      <ul class="enemies" aria-label="てき">
        {#if enemyPage.items.length === 0}
          <li class="empty">てきは ぜんぶ たおした！</li>
        {/if}
        {#each enemyPage.items as enemy (enemy.task.id)}
          <li class="enemy-slot" class:boss={enemy.isBoss}>
            <button
              type="button"
              class="enemy"
              class:selected={enemy.task.id === selectedTaskId}
              aria-pressed={enemy.task.id === selectedTaskId}
              data-testid="enemy-{enemy.task.id}"
              data-boss={enemy.isBoss ? 'true' : undefined}
              onclick={() => selectEnemy(enemy)}
            >
              <span class="cursor" aria-hidden="true">▶</span>
              <Sprite id={enemy.isBoss ? 'boss' : minionSpriteIdFor(enemy.task.id)} scale={enemy.isBoss ? BOSS_SCALE : 1} />
              <span
                class="hp"
                role="meter"
                aria-label="HP"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={enemy.hpPercent}
                data-testid="hp-{enemy.task.id}"
              >
                <span class="hp-fill" style:width="{enemy.hpPercent}%"></span>
              </span>
              <span class="enemy-name">{enemy.task.title}</span>
            </button>
          </li>
        {/each}
      </ul>

      {#if enemyPage.pageCount > 1}
        <div class="pager">
          <button type="button" disabled={enemyPage.page === 0} onclick={() => (requestedPage = enemyPage.page - 1)}>◀ まえ</button>
          <span data-testid="pager-label">
            {enemyPage.page + 1} / {enemyPage.pageCount}{#if enemyPage.hiddenCount > 0}　ほかに {enemyPage.hiddenCount} 体{/if}
          </span>
          <button type="button" disabled={enemyPage.page >= enemyPage.pageCount - 1} onclick={() => (requestedPage = enemyPage.page + 1)}>つぎ ▶</button>
        </div>
      {/if}

      <ul class="heroes" aria-label="パーティ">
        {#each party as member (member.session.id)}
          <li class="hero {member.state}" data-testid="hero-{member.session.id}" data-state={member.state}>
            <Sprite id={heroSpriteIdFor(member.character.id)} />
            <span class="hero-name">♩ {member.character.name}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <MessageWindow {messages} />

  <div class="panels">
    <div class="window commands" role="group" aria-label="コマンド">
      {#if isItemMenuOpen}
        <button type="button" class="command" onclick={() => withTarget(onReview)}>レビュー</button>
        <button type="button" class="command" onclick={() => withTarget(onPlay)}>プレイ</button>
        <button type="button" class="command" onclick={() => (isItemMenuOpen = false)}>もどる</button>
      {:else}
        <button type="button" class="command" onclick={() => withTarget(onFight)}>たたかう</button>
        <button type="button" class="command" onclick={() => withTarget(onInspect)}>しらべる</button>
        <button type="button" class="command" onclick={openItemMenu}>どうぐ</button>
        <button type="button" class="command" onclick={onSummon}>しょうかん</button>
        <button type="button" class="command" onclick={flee}>にげる</button>
      {/if}
    </div>

    <div class="window status">
      <h2>パーティ</h2>
      {#if party.length === 0}
        <p class="muted">だれも たたかっていない</p>
      {/if}
      <ul class="party-list">
        {#each party as member (member.session.id)}
          <li class="party-row {member.state}">
            <span class="party-name">{member.character.name}</span>
            <span class="atb" aria-hidden="true"><span class="atb-fill"></span></span>
            <span class="party-state">{PARTY_STATE_LABELS[member.state]}</span>
          </li>
        {/each}
      </ul>
      <h2>げきはログ</h2>
      {#if defeated.length === 0}
        <p class="muted">まだ たおしていない</p>
      {/if}
      <ul class="defeated-list" data-testid="defeated-log">
        {#each defeated.slice(0, 5) as task (task.id)}
          <li>{task.title}</li>
        {/each}
      </ul>
    </div>
  </div>
</section>

<style>
  .battle {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    height: 100%;
    min-height: 0;
    padding: var(--space-3) var(--space-4) var(--space-4);
    overflow: auto;
    background: var(--app-bg);
    color: var(--color-text);
    text-shadow: var(--text-shadow);
  }

  .tablist {
    display: flex;
    gap: var(--space-2);
    overflow-x: auto;
  }

  .tab {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-4);
    font: inherit;
    color: var(--color-text);
    background: var(--window-sunken-bg);
    box-shadow: var(--window-sunken-frame);
    border: 0;
    border-radius: var(--radius-md);
    cursor: pointer;
    white-space: nowrap;
  }

  .tab[aria-selected='true'] {
    background: var(--window-bg);
    box-shadow: var(--window-frame);
    color: var(--color-accent);
  }

  .dot {
    width: var(--space-2);
    height: var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--tab-color);
  }

  .field {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: var(--space-3);
    min-height: var(--battle-field-height);
    padding: var(--space-4);
    background: var(--window-sunken-bg);
    box-shadow: var(--window-sunken-frame);
    border-radius: var(--radius-md);
  }

  .enemies,
  .heroes,
  .party-list,
  .defeated-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .enemies {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: center;
    gap: var(--space-4);
  }

  .enemy-slot {
    width: var(--battle-enemy-slot-width);
  }

  .enemy-slot.boss {
    width: calc(var(--battle-enemy-slot-width) * 1.5);
  }

  .enemy {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-2);
    font: inherit;
    color: inherit;
    text-shadow: inherit;
    background: transparent;
    border: 0;
    border-radius: var(--radius-md);
    cursor: pointer;
  }

  .enemy:hover {
    background: var(--color-surface-hover);
  }

  .enemy:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* 選択中は ▶ カーソルを出す。色だけに頼らず形でも分かるようにする */
  .cursor {
    position: absolute;
    top: 50%;
    left: 0;
    visibility: hidden;
    color: var(--color-accent);
  }

  .enemy.selected .cursor {
    visibility: visible;
  }

  .hp {
    display: block;
    width: 80%;
    height: var(--battle-hp-bar-height);
    background: var(--color-surface-sunken);
    box-shadow: var(--window-sunken-frame);
  }

  .hp-fill {
    display: block;
    height: 100%;
    background: var(--color-success);
  }

  .enemy-name {
    max-width: 100%;
    font-size: var(--font-size-sm);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pager {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    font-size: var(--font-size-sm);
  }

  .pager button {
    font: inherit;
    color: var(--color-text);
    background: var(--window-bg);
    box-shadow: var(--window-frame);
    border: 0;
    border-radius: var(--radius-sm);
    padding: var(--space-1) var(--space-3);
    cursor: pointer;
  }

  .pager button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .heroes {
    display: flex;
    justify-content: center;
    gap: var(--space-5);
  }

  .hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--font-size-sm);
  }

  .hero.waiting {
    animation: blink var(--battle-blink-duration) steps(2, start) infinite;
  }

  .hero.victory {
    animation: cheer var(--battle-blink-duration) ease-in-out infinite;
  }

  /* 倒れるのは絵だけ。名前まで回すと読めなくなる */
  .hero.down {
    filter: grayscale(1);
    opacity: 0.7;
  }

  .hero.down :global(.sprite) {
    transform: rotate(-90deg);
  }

  .hero.fighting {
    animation: lunge var(--battle-atb-duration) ease-in-out infinite;
  }

  .panels {
    display: grid;
    grid-template-columns: var(--battle-command-width) 1fr;
    gap: var(--space-3);
  }

  .window {
    padding: var(--space-3) var(--space-4);
    background: var(--window-bg);
    box-shadow: var(--window-frame);
    border-radius: var(--radius-md);
  }

  .commands {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-1) var(--space-3);
    align-content: start;
  }

  .command {
    padding: var(--space-1) var(--space-2);
    font: inherit;
    font-size: var(--font-size-md);
    color: var(--color-text);
    text-align: left;
    text-shadow: inherit;
    background: transparent;
    border: 0;
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .command:hover,
  .command:focus-visible {
    color: var(--color-accent);
    outline: none;
    background: var(--color-surface-hover);
  }

  .command:hover::before,
  .command:focus-visible::before {
    content: '▶';
    margin-inline-end: var(--space-1);
  }

  h2 {
    margin: 0 0 var(--space-1);
    font-size: var(--font-size-sm);
    color: var(--color-accent);
  }

  .status h2:not(:first-child) {
    margin-top: var(--space-3);
  }

  .muted,
  .empty {
    margin: 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .party-row {
    display: grid;
    grid-template-columns: 4rem 1fr 6rem;
    align-items: center;
    gap: var(--space-3);
    font-size: var(--font-size-sm);
  }

  .atb {
    display: block;
    height: var(--battle-hp-bar-height);
    background: var(--color-surface-sunken);
    box-shadow: var(--window-sunken-frame);
  }

  .atb-fill {
    display: block;
    height: 100%;
    width: 0;
    background: var(--color-status-running);
  }

  .party-row.fighting .atb-fill {
    animation: atb var(--battle-atb-duration) linear infinite;
  }

  .party-row.waiting .atb-fill,
  .party-row.victory .atb-fill {
    width: 100%;
    background: var(--color-status-waiting);
  }

  .party-row.victory .atb-fill {
    background: var(--color-status-exited);
  }

  .party-row.down .party-state {
    color: var(--color-status-failed);
  }

  .defeated-list {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .defeated-list li {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @keyframes atb {
    from {
      width: 0;
    }
    to {
      width: 100%;
    }
  }

  @keyframes blink {
    to {
      opacity: 0.35;
    }
  }

  @keyframes cheer {
    50% {
      transform: translateY(calc(var(--space-2) * -1));
    }
  }

  @keyframes lunge {
    50% {
      transform: translateX(var(--space-2));
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .hero,
    .atb-fill,
    :global(.more) {
      animation: none;
    }
  }
</style>
