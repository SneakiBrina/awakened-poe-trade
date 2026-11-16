<template>
  <div v-if="status !== 'idle'" class="mb-2 flex items-baseline gap-2 text-sm">
    <i class="fas fa-robot text-gray-600" :title="`${provider.label}: ${model}`" />
    <template v-if="status === 'loading'">
      <span class="flex-1 text-gray-500">Picking filters... {{ elapsed }}s</span>
      <button class="btn" @click="cancel">Cancel</button>
    </template>
    <template v-else-if="status === 'applied'">
      <span class="flex-1">{{ reason }}</span>
      <button class="btn" @click="undo">Undo</button>
    </template>
    <template v-else-if="status === 'skipped'">
      <span class="flex-1 text-gray-500">You changed the filters, so the AI picks weren't applied.</span>
      <button class="btn" @click="applyAnyway">Apply</button>
    </template>
    <template v-else-if="status === 'error'">
      <span class="flex-1 text-orange-400">{{ error }}</span>
    </template>
  </div>
</template>

<script lang="ts">
import { defineComponent, onBeforeUnmount, PropType, ref, watch } from 'vue'
import type { ParsedItem } from '@/parser'
import type { FilterOrGroup } from '../filters/interfaces'
import type { AiProvider } from './providers'
import {
  AiCancelledError, applyPicks, candidateFilters, describeError, describeSearch, requestFilterPicks,
  restore, snapshot, type FilterPick, type FilterState
} from './filter-picks'
import { logAiEvent } from './debug-log'

export default defineComponent({
  name: 'AiFilterPicks',
  props: {
    item: {
      type: Object as PropType<ParsedItem>,
      required: true
    },
    stats: {
      type: Array as PropType<FilterOrGroup[]>,
      required: true
    },
    provider: {
      type: Object as PropType<AiProvider>,
      required: true
    },
    model: {
      type: String,
      required: true
    }
  },
  setup (props) {
    const status = ref<'idle' | 'loading' | 'applied' | 'skipped' | 'error'>('idle')
    const reason = ref('')
    const error = ref('')
    const elapsed = ref(0)
    let beforePicks: FilterState[] | null = null
    let pendingPicks: FilterPick[] | null = null
    let logId: string | null = null
    let inFlight: AbortController | null = null
    let ticker: ReturnType<typeof setInterval> | undefined

    function log (event: string, extra: Record<string, unknown> = {}) {
      if (logId) logAiEvent({ event, id: logId, ...extra })
    }

    function stopWaiting () {
      inFlight?.abort()
      inFlight = null
      clearInterval(ticker)
    }

    watch(() => props.item, async (item) => {
      stopWaiting() // a request for the previous item is no longer needed
      status.value = 'idle'
      beforePicks = null
      pendingPicks = null
      logId = null

      const filters = candidateFilters(props.stats)
      if (!filters.length) return

      const before = snapshot(filters)
      const beforeJson = JSON.stringify(before)
      const controller = new AbortController()
      inFlight = controller
      status.value = 'loading'
      elapsed.value = 0
      ticker = setInterval(() => { elapsed.value += 1 }, 1000)
      try {
        const result = await requestFilterPicks(item, filters, props.provider, props.model, controller.signal)
        if (props.item !== item || controller.signal.aborted) return // cancelled or a newer item is being checked

        reason.value = result.reason
        logId = result.logId
        if (JSON.stringify(snapshot(filters)) !== beforeJson) {
          // don't overwrite edits the player made while waiting
          pendingPicks = result.picks
          status.value = 'skipped'
          log('skipped')
          return
        }
        applyPicks(filters, result.picks)
        beforePicks = before
        status.value = 'applied'
        log('applied')
      } catch (err) {
        if (props.item !== item || err instanceof AiCancelledError) return
        error.value = describeError(err)
        status.value = 'error'
      } finally {
        if (inFlight === controller) {
          inFlight = null
          clearInterval(ticker)
        }
      }
    }, { immediate: true })

    onBeforeUnmount(stopWaiting)

    /** Gives up on the AI for this item; APT's default filters stay as they are. */
    function cancel () {
      stopWaiting()
      status.value = 'idle'
    }

    function undo () {
      if (beforePicks) restore(candidateFilters(props.stats), beforePicks)
      status.value = 'idle'
      log('undo')
    }

    function applyAnyway () {
      if (!pendingPicks) return
      const filters = candidateFilters(props.stats)
      beforePicks = snapshot(filters)
      applyPicks(filters, pendingPicks)
      pendingPicks = null
      status.value = 'applied'
      log('applied', { afterSkip: true })
    }

    /** Called by the price-check window when a search runs: records what was actually searched. */
    function logSearch () {
      log('search', {
        aiStatus: status.value,
        searched: describeSearch(candidateFilters(props.stats))
      })
    }

    /** Called by the price-check window when that search's results have loaded. */
    function logResults (summary: Record<string, unknown>) {
      log('results', summary)
    }

    return { status, reason, error, elapsed, cancel, undo, applyAnyway, logSearch, logResults }
  }
})
</script>
