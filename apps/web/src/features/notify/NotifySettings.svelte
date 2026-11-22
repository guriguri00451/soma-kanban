<script lang="ts">
  import { onDestroy } from 'svelte'
  import { isBrowserNotificationSupported, sendTestNotification } from './notify-effects'
  import { getNotifySettings, type NotifySettingsStore } from './settings.svelte'
  import { createSoundPlayer } from './sound'

  interface Props {
    settings?: NotifySettingsStore
  }

  let { settings = getNotifySettings() }: Props = $props()

  const isSupported = isBrowserNotificationSupported()
  let permission = $state<NotificationPermission | 'unsupported'>(isSupported ? Notification.permission : 'unsupported')
  let isRequesting = $state(false)
  const sound = createSoundPlayer()
  onDestroy(() => sound.dispose())

  // 許可ダイアログは、このボタンを押したときだけ出す（開いただけで求めない）
  async function enable(): Promise<void> {
    if (isRequesting || !isSupported) return
    isRequesting = true
    try {
      permission = await Notification.requestPermission()
      if (permission === 'granted') settings.update({ browser: true })
    } catch (error) {
      console.warn('通知の許可を取得できませんでした', error)
    } finally {
      isRequesting = false
    }
  }

  const volumePercent = $derived(Math.round(settings.value.volume * 100))
</script>

<section aria-labelledby="notify-settings-heading" class="notify-settings">
  <h3 id="notify-settings-heading">通知</h3>

  <div class="group">
    <label class="check">
      <input
        type="checkbox"
        checked={settings.value.browser}
        onchange={(event) => settings.update({ browser: event.currentTarget.checked })}
      />
      ブラウザ通知（タブを見ていないときだけ）
    </label>
    {#if permission === 'unsupported'}
      <p class="hint">このブラウザはブラウザ通知に対応していません。</p>
    {:else if permission === 'default'}
      <p class="hint">
        ブラウザの許可がまだです。
        <button type="button" disabled={isRequesting} onclick={enable}>通知を有効にする</button>
      </p>
    {:else if permission === 'denied'}
      <p class="hint" role="status">通知がブラウザでブロックされています。ブラウザのサイトの設定で通知を許可してください。</p>
    {:else}
      <p class="hint">ブラウザの許可: 済み</p>
    {/if}
  </div>

  <div class="group">
    <label class="check">
      <input
        type="checkbox"
        checked={settings.value.sound}
        onchange={(event) => settings.update({ sound: event.currentTarget.checked })}
      />
      通知音
    </label>
    <label class="volume">
      <span>音量 <output>{volumePercent}%</output></span>
      <input
        type="range"
        min="0"
        max="1"
        step="0.05"
        aria-label="音量"
        value={settings.value.volume}
        disabled={!settings.value.sound}
        oninput={(event) => settings.update({ volume: event.currentTarget.valueAsNumber })}
      />
    </label>
  </div>

  <p class="hint">macOS 通知は常に有効です（サーバから送られるため、ここでは切り替えられません）。</p>

  <div class="buttons">
    <button type="button" onclick={() => sendTestNotification(settings.value, sound)}>テスト通知</button>
  </div>
</section>

<style>
  .group {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    margin-bottom: var(--space-3);
  }

  .check,
  .volume {
    display: flex;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
  }

  .check {
    align-items: center;
  }

  .volume {
    align-items: center;
    flex-direction: row;
    color: var(--color-text-muted);
  }

  .volume input {
    flex: 1;
  }

  .hint {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }
</style>
