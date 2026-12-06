<script lang="ts">
  import type { TaskBodyProps } from '../body-props'

  // N-012c が確認と実行の中身に置き換える仮の部品
  let { onBack }: TaskBodyProps & { onBack: () => void } = $props()
</script>

<section class="task-section" data-testid="finish-section">
  <h3>完了処理</h3>
  <p class="task-muted">完了処理の画面は準備中です。</p>
  <button type="button" class="task-button" data-testid="finish-back" onclick={onBack}>レビューに戻る</button>
</section>
