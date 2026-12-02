<template>
  <div v-if="!error" class="layout-column min-h-0" style="height: auto;">
    <div v-if="item.info.exchangeable" :class="$style.legacyMessage">
      {{ t(':legacy_bulk_xchg_msg') }}
    </div>
    <div class="mb-2 flex pl-2">
      <div class="flex items-baseline text-gray-500 mr-2">
        <span class="mr-1">{{ t(':matched') }}</span>
        <span v-if="!list" class="text-gray-600">...</span>
        <span v-else>{{ list.total }}{{ list.inexact ? '+' : '' }}</span>
        <span v-if="list && originalUnique" class="ml-2 text-gray-400"
          :title="`The trade site can't search by original unique, so the cheapest listings are fetched and filtered`"
          >· {{ matchedCount }} {{ originalUnique }} in cheapest {{ fetchedCount }}</span>
      </div>
      <online-filter v-if="list" :filters="filters" api="trade" />
      <div class="flex-1"></div>
      <trade-links v-if="list"
        :get-link="makeTradeLink" />
    </div>
    <div class="layout-column overflow-y-auto overflow-x-hidden">
      <table class="table-stripped w-full">
        <thead>
          <tr class="text-left">
            <th :class="$style.tableHeading">
              <div class="px-2">{{ t(':price') }}</div>
            </th>
            <th v-if="item.stackSize" :class="$style.tableHeading">
              <div class="px-2">{{ t(':stock') }}</div>
            </th>
            <th v-if="filters.itemLevel" :class="$style.tableHeading">
              <div class="px-2">{{ t(':item_level') }}</div>
            </th>
            <th v-if="item.category === 'Gem'" :class="$style.tableHeading">
              <div class="px-2">{{ t(':gem_level') }}</div>
            </th>
            <th v-if="filters.quality || item.category === 'Gem'" :class="$style.tableHeading">
              <div class="px-2">{{ t(':quality') }}</div>
            </th>
            <th v-if="item.info.refName === `Facetor's Lens`" :class="$style.tableHeading">
              <div class="px-2">{{ t(':stored_experience') }}</div>
            </th>
            <th :class="[$style.tableHeading, { 'w-full': !showSeller }]">
              <div class="pr-2 pl-4">
                <span class="ml-1" style="padding-left: 0.375rem;">{{ t(':listed') }}</span>
              </div>
            </th>
            <th v-if="showSeller" class="w-full" :class="$style.tableHeading">
              <div class="px-2">{{ t(':seller') }}</div>
            </th>
          </tr>
        </thead>
        <tbody style="overflow: scroll;">
          <template v-for="(result, idx) in groupedResults">
            <tr v-if="!result" :key="idx">
              <td colspan="100" class="text-transparent">***</td>
            </tr>
            <tr v-else :key="result.id">
              <td class="px-2 whitespace-nowrap">
                <span :class="{ 'line-through': result.priceCurrency === 'exalted' }">{{ result.priceAmount }} {{ result.priceCurrency }}</span>
                <span v-if="result.sellers != null" class="rounded px-1 ml-1 -mr-2 cursor-pointer"
                  :class="countLabel(result) != null ? 'text-gray-100 bg-gray-600' : 'text-gray-800 bg-gray-400'"
                  :title="countTitle(result)"
                  @click="countPrice(result)"
                  ><span class="font-sans">×</span>
                  <template v-if="countLabel(result) != null"> {{ countLabel(result) }}</template>
                  <template v-else> {{ result.listedTimes }}{{ result.more ? '+' : '' }}<span v-if="result.sellers !== result.listedTimes" class="font-sans text-xs"> / {{ result.sellers }} sellers</span></template></span>
                <span v-else-if="result.listedTimes > 2" class="rounded px-1 text-gray-800 bg-gray-400 ml-1 -mr-2"><span class="font-sans">×</span> {{ result.listedTimes }}</span>
                <span v-else-if="!result.hasFee" :class="$style.stashListing">
                  <img :class="$style.stashIcon" src="/images/stash.png">
                  <i v-if="!result.hasNote" class="fas fa-question" />
                </span>
              </td>
              <td v-if="item.stackSize" class="px-2 text-right">{{ result.stackSize }}</td>
              <td v-if="filters.itemLevel" class="px-2 whitespace-nowrap text-right">{{ result.itemLevel }}</td>
              <td v-if="item.category === 'Gem'" class="pl-2 whitespace-nowrap">{{ result.level }}</td>
              <td v-if="filters.quality || item.category === 'Gem'" class="px-2 whitespace-nowrap text-blue-400 text-right">{{ result.quality }}</td>
              <td v-if="item.info.refName === `Facetor's Lens`" class="px-2 text-right">{{ result.storedExperience }}</td>
              <td class="pr-2 pl-4 whitespace-nowrap">
                <div class="inline-flex items-center">
                  <div :class="[$style.accountStatus, $style[result.accountStatus]]"></div>
                  <div class="ml-1 font-sans text-xs">{{ result.relativeDate }}</div>
                </div>
                <span v-if="!showSeller && result.isMine" class="rounded px-1 text-gray-800 bg-gray-400 ml-1">{{ t('You') }}</span>
              </td>
              <td v-if="showSeller" class="px-2 whitespace-nowrap">
                <span v-if="result.isMine" class="rounded px-1 text-gray-800 bg-gray-400">{{ t('You') }}</span>
                <span v-else class="font-sans text-xs">{{ showSeller === 'ign' ? result.ign : result.accountName }}</span>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </div>
  <ui-error-box v-else>
    <template #name>{{ t(':error') }}</template>
    <p v-if="error.includes('JSON')">{{ t('app.leagues_failed_help') }}</p>
    <p v-else>Error: {{ error }}</p>
    <template #actions>
      <button class="btn" @click="execSearch">{{ t('Retry') }}</button>
      <button class="btn" @click="openTradeLink">{{ t('Browser') }}</button>
    </template>
  </ui-error-box>
</template>

<script lang="ts">
import { defineComponent, computed, watch, PropType, inject, shallowReactive, shallowRef } from 'vue'
import { useI18nNs } from '@/web/i18n'
import UiErrorBox from '@/web/ui/UiErrorBox.vue'
import { requestTradeResultList, requestResults, createTradeRequest, PricingResult, SearchResult, TradeRequest } from './pathofexile-trade'
import { getTradeEndpoint } from './common'
import { AppConfig } from '@/web/Config'
import { PriceCheckWidget } from '@/web/overlay/interfaces'
import { ItemFilters, FilterOrGroup } from '../filters/interfaces'
import { ParsedItem } from '@/parser'
import { artificialSlowdown } from './artificial-slowdown'
import OnlineFilter from './OnlineFilter.vue'
import TradeLinks from './TradeLinks.vue'

const slowdown = artificialSlowdown(900)

const SHOW_RESULTS = 20
const API_FETCH_LIMIT = 100
const MIN_NOT_GROUPED = 7
const MIN_GROUPED = 10

/** Summary of a finished search, emitted as `results` (used by the AI debug log). */
export interface TradeResultsSummary {
  league: string
  /** The request body sent to the trade search API. */
  query: TradeRequest
  searchId: string | null
  total: number
  inexact: boolean
  listings: Array<{ price: string, listedTimes: number, listed: string, status: string }>
  /** Set when listings were filtered client-side to this original unique. */
  originalUnique?: string
  /** Listings fetched before filtering. */
  fetched?: number
  error?: string
}

type PriceCount = { total: number, inexact: boolean } | 'loading' | 'error'

function priceKey (result: { priceAmount: number, priceCurrency: string }) {
  return `${result.priceAmount} ${result.priceCurrency}`
}

/** One row per price (results come sorted by price), counting listings and sellers. */
function groupedByPrice (results: PricingResult[], hasMore: boolean) {
  const out: Array<PricingResult & { listedTimes: number, sellers: number, more?: boolean }> = []
  const sellers = new Map<string, Set<string>>()
  for (const result of results) {
    if (result == null) break
    const key = `${result.priceAmount} ${result.priceCurrency}`
    const existing = out.find(added =>
      added.priceAmount === result.priceAmount && added.priceCurrency === result.priceCurrency)
    if (!sellers.has(key)) sellers.set(key, new Set())
    sellers.get(key)!.add(result.accountName)
    if (existing) {
      existing.listedTimes += 1
      existing.sellers = sellers.get(key)!.size
      if (result.isMine) existing.isMine = true
    } else {
      out.push({ ...result, listedTimes: 1, sellers: 1 })
    }
  }
  // listings past the fetched ones are pricier or equal, so only the
  // last price can be undercounted
  if (out.length && hasMore) {
    out[out.length - 1].more = true
  }
  return out
}

function useTradeApi (onDone: (summary: TradeResultsSummary) => void) {
  let searchId = 0
  let collapseMerchant = false
  const groupByPrice = shallowRef(false)
  const error = shallowRef<string | null>(null)
  const searchResult = shallowRef<SearchResult | null>(null)
  const fetchResults = shallowRef<PricingResult[]>([])
  // listings fetched so far, before the original-unique filter
  const fetchedCount = shallowRef(0)
  const originalUnique = shallowRef<string | undefined>(undefined)
  // full listing counts per price, searched when the user clicks a row
  const priceCounts = shallowReactive(new Map<string, PriceCount>())
  let lastRequest: { body: TradeRequest, league: string } | null = null

  const groupedResults = computed(() => {
    if (groupByPrice.value) {
      return groupedByPrice(fetchResults.value, fetchedCount.value < (searchResult.value?.total ?? 0))
    }
    const out: Array<PricingResult & { listedTimes: number, sellers?: number, more?: boolean }> = []
    for (const result of fetchResults.value) {
      if (result == null) break
      if (out.length === 0 || (result.hasFee && !collapseMerchant)) {
        out.push({ listedTimes: 1, ...result })
        continue
      }
      const existingRes = out.find((added, idx) =>
        (
          added.accountName === result.accountName &&
          added.priceCurrency === result.priceCurrency &&
          added.priceAmount === result.priceAmount
        ) ||
        (
          added.accountName === result.accountName &&
          (out.length - idx) <= 2 // last or prev
        )
      )
      if (existingRes) {
        if (existingRes.stackSize) {
          existingRes.stackSize += result.stackSize!
        } else {
          existingRes.listedTimes += 1
        }
      } else {
        out.push({ listedTimes: 1, ...result })
      }
    }
    return out
  })

  async function search (filters: ItemFilters, stats: FilterOrGroup[]) {
    try {
      searchId += 1
      error.value = null
      searchResult.value = null
      const _fetchResults: PricingResult[] = shallowReactive([])
      fetchResults.value = _fetchResults
      fetchedCount.value = 0
      const wanted = filters.trade.originalUnique
      originalUnique.value = wanted
      function addResults (results: PricingResult[]) {
        fetchedCount.value += results.length
        _fetchResults.push(...(wanted ? results.filter(r => r.originalUnique === wanted) : results))
      }

      const _searchId = searchId
      const request = createTradeRequest(filters, stats)
      priceCounts.clear()
      lastRequest = { body: request, league: filters.trade.league }
      const _searchResult = await requestTradeResultList(request, filters.trade.league)
      if (_searchId !== searchId) {
        return
      }
      searchResult.value = _searchResult
      collapseMerchant = filters.trade.collapseMerchant
      groupByPrice.value = Boolean(filters.trade.groupByPrice)

      // first two req are parallel, then sequential on demand
      {
        const r1 = (_searchResult.result.length > 0)
          ? requestResults(_searchResult.id, _searchResult.result.slice(0, 10), { accountName: AppConfig().accountName })
              .then(results => { addResults(results) })
          : Promise.resolve()
        const r2 = (_searchResult.result.length > 10)
          ? requestResults(_searchResult.id, _searchResult.result.slice(10, 20), { accountName: AppConfig().accountName })
              .then(results => r1
                .then(() => { addResults(results) }))
          : Promise.resolve()
        await Promise.all([r1, r2])
      }

      let fetched = 20
      async function fetchMore (): Promise<void> {
        if (_searchId !== searchId) return
        const totalGrouped = groupedResults.value.length
        const totalNotGrouped = groupedResults.value.reduce((len, res) =>
          res.listedTimes <= 2 ? len + 1 : len, 0)
        if (
          (totalNotGrouped < MIN_NOT_GROUPED || totalGrouped < MIN_GROUPED) &&
          fetched < _searchResult.result.length &&
          fetched < API_FETCH_LIMIT
        ) {
          await requestResults(_searchResult.id, _searchResult.result.slice(fetched, fetched + 10), { accountName: AppConfig().accountName })
            .then(results => { addResults(results) })
          fetched += 10
          return fetchMore()
        }
      }
      await fetchMore()
      if (_searchId === searchId) {
        onDone({
          league: filters.trade.league,
          query: request,
          searchId: _searchResult.id,
          total: _searchResult.total,
          inexact: Boolean(_searchResult.inexact),
          listings: groupedResults.value.slice(0, 10).map(r => ({
            price: `${r.priceAmount} ${r.priceCurrency}`,
            listedTimes: r.listedTimes,
            listed: r.relativeDate,
            status: r.accountStatus
          })),
          ...(wanted ? { originalUnique: wanted, fetched: fetchedCount.value } : {})
        })
      }
    } catch (err) {
      error.value = (err as Error).message
      onDone({
        league: filters.trade.league,
        query: createTradeRequest(filters, stats),
        searchId: null,
        total: 0,
        inexact: false,
        listings: [],
        error: error.value
      })
    }
  }

  /** Counts every listing at one price (one extra search), like a min=max search on the site. */
  async function countPrice (row: { priceAmount: number, priceCurrency: string }) {
    // a price search can't be limited to one original unique, so it would overcount
    if (!lastRequest || originalUnique.value) return
    const key = priceKey(row)
    const current = priceCounts.get(key)
    if (current === 'loading' || (current && current !== 'error')) return

    const _searchId = searchId
    const body = JSON.parse(JSON.stringify(lastRequest.body)) as TradeRequest
    body.query.filters.trade_filters ??= { filters: {} }
    body.query.filters.trade_filters.filters.price = {
      min: row.priceAmount,
      max: row.priceAmount,
      // the listed currency, not chaos equivalent, so it matches the row
      option: row.priceCurrency
    }
    priceCounts.set(key, 'loading')
    try {
      const res = await requestTradeResultList(body, lastRequest.league)
      if (_searchId !== searchId) return
      priceCounts.set(key, { total: res.total, inexact: Boolean(res.inexact) })
    } catch {
      if (_searchId !== searchId) return
      priceCounts.set(key, 'error')
    }
  }

  return { error, searchResult, groupedResults, search, priceCounts, countPrice, fetchedCount, originalUnique, fetchResults }
}

export default defineComponent({
  components: { OnlineFilter, TradeLinks, UiErrorBox },
  emits: ['reset', 'results'],
  props: {
    filters: {
      type: Object as PropType<ItemFilters>,
      required: true
    },
    stats: {
      type: Array as PropType<FilterOrGroup[]>,
      required: true
    },
    item: {
      type: Object as PropType<ParsedItem>,
      required: true
    }
  },
  setup (props, ctx) {
    const widget = computed(() => AppConfig<PriceCheckWidget>('price-check')!)

    watch(() => props.item, (item) => {
      slowdown.reset(item)
    }, { immediate: true })

    const { error, searchResult, groupedResults, search, priceCounts, countPrice, fetchedCount, originalUnique, fetchResults } = useTradeApi(summary => ctx.emit('results', summary))

    type Row = { priceAmount: number, priceCurrency: string, listedTimes: number, sellers?: number, more?: boolean }
    /** Text for a counted price, or null when it hasn't been counted. */
    function countLabel (row: Row): string | null {
      const count = priceCounts.get(priceKey(row))
      if (count == null) return null
      if (count === 'loading') return '…'
      if (count === 'error') return '?'
      return `${count.total}${count.inexact ? '+' : ''}`
    }
    function countTitle (row: Row) {
      const count = priceCounts.get(priceKey(row))
      if (count === 'error') return 'Count failed (rate limit?), click to retry'
      if (count && count !== 'loading') return `${count.total} instant-buyout listing(s) at exactly ${priceKey(row)}`
      return `${row.listedTimes}${row.more ? '+' : ''} listing(s) from ${row.sellers} seller(s) in the fetched results` +
        (row.more ? ' — more not fetched' : '') +
        '\nClick to count every listing at this price (uses one search)'
    }

    const showBrowser = inject<(url: string) => void>('builtin-browser')!

    function makeTradeLink () {
      return (searchResult.value)
        ? `https://${getTradeEndpoint()}/trade/search/${props.filters.trade.league}/${searchResult.value.id}`
        : `https://${getTradeEndpoint()}/trade/search/${props.filters.trade.league}?q=${JSON.stringify(createTradeRequest(props.filters, props.stats))}`
    }

    const { t } = useI18nNs('trade_result')

    return {
      t,
      list: searchResult,
      groupedResults: computed(() => {
        if (!slowdown.isReady.value) {
          return Array<undefined>(SHOW_RESULTS)
        } else {
          return [
            ...groupedResults.value,
            ...(groupedResults.value.length < SHOW_RESULTS
              ? Array<undefined>(SHOW_RESULTS - groupedResults.value.length)
              : [])
          ]
        }
      }),
      execSearch: () => { search(props.filters, props.stats) },
      fetchedCount,
      originalUnique,
      matchedCount: computed(() => fetchResults.value.length),
      countPrice,
      countLabel,
      countTitle,
      error,
      showSeller: computed(() => widget.value.showSeller),
      makeTradeLink,
      openTradeLink () {
        showBrowser(makeTradeLink())
        ctx.emit('reset')
      }
    }
  }
})
</script>

<style lang="postcss" module>
.tableHeading {
  @apply sticky top-0;
  @apply bg-gray-800;
  @apply p-0 m-0;
  white-space: nowrap;

  & > div {
    @apply border-b border-gray-700;
  }
}

.accountStatus {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 100%;

  /* &.online {} */
  &.offline { @apply bg-red-600; }
  &.afk { @apply bg-orange-500; }
}

.stashListing {
  position: relative;
  display: inline-block;
  @apply ml-1 -mr-1;

  & > i {
    position: absolute;
    line-height: inherit;
    left: 0;
    right: 0;
    text-align: center;
    text-shadow: 1px 1px 1px black;
  }
}

.stashIcon {
  filter: grayscale(1) opacity(0.5);
  display: inline-block;
  max-width: none;
  height: 1.25rem;
  vertical-align: bottom;
}

.legacyMessage {
  @apply rounded p-2 mb-3;
  @apply border border-gray-600 bg-gray-700;
  text-wrap-style: balance;
  text-align: center;
}
</style>
