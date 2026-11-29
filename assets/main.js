const API_URL = './tweet2sqlite3.php'
const PARAM_KEYS = ['query', 'since', 'until', 'targetId']

let observer = null
let abortController = null

Vue.createApp({
  data() {
    return {
      params: {},
      page: 1,
      tweets: [],
      allCount: 0,
      procTime: 0,
      loading: false,
      done: false,
      error: false,
      form: { query: '', since: '', until: '', targetId: '' },
      selected: null,
    }
  },

  computed: {
    totalCount() {
      return this.allCount.toLocaleString()
    },
    heldCount() {
      return this.tweets.length.toLocaleString()
    },
    procTimeText() {
      return `${this.procTime.toLocaleString()} ms`
    },
    notFound() {
      return this.done && this.tweets.length === 0
    },
  },

  mounted() {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) this.loadMore()
      },
      { rootMargin: '300px' }
    )
    observer.observe(this.$refs.sentinel)

    window.addEventListener('keydown', (e) => {
      if (e.key !== '/') return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.isComposing || e.repeat) return
      const t = e.target
      if (t.isContentEditable || t.matches('input, textarea, select')) return
      if (document.querySelector('dialog[open]')) return
      e.preventDefault()
      this.openSearch()
    })

    window.addEventListener('popstate', () => this.applyRoute())
    this.applyRoute()
  },

  methods: {
    readParams() {
      const usp = new URLSearchParams(location.search)
      const params = {}
      PARAM_KEYS.forEach((k) => {
        if (usp.has(k)) params[k] = usp.get(k)
      })
      return params
    },
    hrefFor(params) {
      const qs = new URLSearchParams(params).toString()
      return location.pathname + (qs ? `?${qs}` : '')
    },
    navigate(params) {
      this.$refs.searchDialog.close()
      this.$refs.tweetDialog.close()
      const href = this.hrefFor(params)
      if (href === location.pathname + location.search) return

      history.pushState(null, '', href)
      window.scrollTo(0, 0)
      this.applyRoute()
    },
    applyRoute() {
      this.params = this.readParams()
      PARAM_KEYS.forEach((k) => {
        this.form[k] = this.params[k] ?? ''
      })

      abortController?.abort()
      abortController = null
      this.tweets = []
      this.allCount = 0
      this.procTime = 0
      this.page = 1
      this.loading = false
      this.done = false
      this.error = false
      this.loadMore()
    },

    async loadMore() {
      if (this.loading || this.done || this.error) return
      this.loading = true

      const usp = new URLSearchParams({ page: this.page, ...this.params })
      const url = `${API_URL}?${usp}`
      const ctrl = (abortController = new AbortController())
      try {
        const res = await fetch(url, { signal: ctrl.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const json = await res.json()

        this.tweets.push(...json.data.toReversed().map(this.toViewData))
        this.allCount = json.allCount
        this.procTime = json.procTime
        this.page++
        if (json.data.length === 0 || this.tweets.length >= this.allCount) {
          this.done = true
        }
      } catch (e) {
        if (e.name === 'AbortError') return
        console.error(e)
        this.error = true
      } finally {
        if (abortController === ctrl) {
          abortController = null
          this.loading = false
          this.$nextTick(() => this.recheck())
        }
      }
    },
    retry() {
      this.error = false
      this.loadMore()
    },
    recheck() {
      if (this.done || this.error) return
      observer.unobserve(this.$refs.sentinel)
      observer.observe(this.$refs.sentinel)
    },

    openSearch() {
      this.$refs.searchDialog.showModal()
    },
    search() {
      const params = {}
      if (/^\d+$/.test(this.form.targetId)) {
        params.targetId = this.form.targetId
      } else {
        ;['query', 'since', 'until'].forEach((k) => {
          if (this.form[k]) params[k] = this.form[k]
        })
      }
      this.navigate(params)
    },

    async openTweet(tweet) {
      if (getSelection().toString()) return
      this.selected = tweet
      await this.$nextTick()
      this.$refs.tweetDialog.showModal()
    },
    closeTweet() {
      this.$refs.tweetDialog.close()
    },
    onBackdrop(e) {
      if (e.target === e.currentTarget) e.currentTarget.close()
    },

    toViewData(t) {
      const urls = t.entities?.urls ?? []
      const mentions = t.entities?.user_mentions ?? []
      const media = (t.extended_entities?.media ?? []).map((m) => {
        const isPhoto = m.type === 'photo'
        const isVideo = m.type === 'video'
        const isGif = m.type === 'animated_gif'
        const videoInfo = !isPhoto
          ? {
              aspect_ratio: (m.video_info?.aspect_ratio ?? [16, 9]).join(' / '),
              variants: [...(m.video_info?.variants ?? [])].sort(
                (a, b) =>
                  Number(b.bitrate ?? Infinity) - Number(a.bitrate ?? Infinity)
              ),
            }
          : null

        return Object.freeze({
          id: m.id,
          id_str: m.id_str,
          url: m.url,
          media_url_https: m.media_url_https,
          is_photo: isPhoto,
          is_video: isVideo,
          is_gif: isGif,
          video_info: videoInfo,
        })
      })

      const fullText = (trimMediaUrl) => {
        let text = t.full_text
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .trim()

        urls.forEach((u) => {
          text = text.replace(u.url, () => u.expanded_url)
        })

        if (media.length === 0) return text
        if (trimMediaUrl) return text.replace(media[0].url, '').trim()

        const expandedUrls = media.map((m) => {
          if (m.is_video) {
            const v = m.video_info.variants
            return (v.length >= 2 ? v[1] : v[0]).url
          }
          return m.media_url_https
        })
        return text.replace(media[0].url, () => expandedUrls.join(' '))
      }

      const d = new Date(t.created_at)
      const p = (n) => String(n).padStart(2, '0')
      const dateText =
        `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ` +
        `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`

      return Object.freeze({
        id: t.id,
        id_str: t.id_str,
        listText: fullText(true),
        detailText: fullText(false),
        urls,
        mentions,
        media,
        via: t.source.replace(/<.+?>/g, ''),
        isoDate: d.toISOString(),
        dateText,
      })
    },
  },
}).mount('#app')
