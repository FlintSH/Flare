<script setup>
import { computed } from 'vue'
import { useData, withBase } from 'vitepress'

const { theme } = useData()
const root = computed(() => theme.value.docsRoot || withBase('/'))
const releases = computed(() => theme.value.docsVersions?.releases || [])
const href = (path) => root.value + path
</script>

<template>
  <div class="version-history">
    <div v-if="!releases.length" class="version-notice">
      <strong>Development preview</strong>
      <p>
        This build describes the working source. The published website has the
        dated release archive. Run
        <code>npm run build:releases --prefix docs/site</code> to preview that
        site locally.
      </p>
    </div>
    <template v-else>
      <p v-if="theme.docsVersions.rolling" class="rolling-entry">
        Using a rolling build?
        <a :href="href(theme.docsVersions.rolling.path)" target="_self"
          >Open rolling docs (unreleased)</a
        >. The default handbook stays on the latest stable release.
      </p>
      <section aria-labelledby="browse-releases">
        <h2 id="browse-releases">Browse releases</h2>
        <p>
          Dates are when each stable release was published, in UTC. Choose a
          version to read its documentation as it existed at that release. What
          changed in Flare itself is in the
          <a :href="href('changelog.html')" target="_self">changelog</a>. For
          the source changes between two releases, use
          <a href="https://github.com/FlintSH/Flare/compare"
            >GitHub's comparison</a
          >.
        </p>
        <ul class="release-list">
          <li v-for="release in releases" :key="release.tag">
            <div>
              <a class="release-title" :href="href(release.path)" target="_self"
                >Flare {{ release.tag }}</a
              >
              <span
                v-if="release.tag === theme.docsVersions.latest"
                class="release-badge"
                >Latest stable</span
              >
            </div>
            <div class="release-meta">
              <time :datetime="release.publishedAt">{{
                release.publishedAt.slice(0, 10)
              }}</time>
              <a
                :href="`https://github.com/FlintSH/Flare/releases/tag/${release.tag}`"
                >Release notes ↗</a
              >
            </div>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.version-history {
  margin: 24px 0;
}
.rolling-entry {
  padding: 12px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
}
.version-notice {
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  padding: 20px;
  background: var(--vp-c-bg-soft);
}
.release-list {
  list-style: none;
  padding: 0;
}
.release-list li {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
  padding: 18px 0;
  border-bottom: 1px solid var(--vp-c-divider);
  margin: 0;
}
.release-title {
  font-size: 18px;
  font-weight: 650;
}
.release-badge {
  display: inline-block;
  margin-left: 10px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-size: 11px;
  font-weight: 600;
}
.release-meta {
  display: flex;
  flex-direction: column;
  align-items: end;
  font-size: 13px;
  color: var(--vp-c-text-2);
}
@media (max-width: 480px) {
  .release-meta {
    align-items: start;
  }
}
</style>
