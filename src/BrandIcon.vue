<template>
  <svg
    class="brand-svg"
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <defs>
      <linearGradient :id="`${uid}-bg`" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#1d2438" />
        <stop offset="100%" stop-color="#0e121c" />
      </linearGradient>
      <linearGradient :id="`${uid}-route`" x1="16" y1="48" x2="48" y2="14" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#7695ff" />
        <stop offset="52%" stop-color="#3b63f6" />
        <stop offset="100%" stop-color="#34d399" />
      </linearGradient>
      <linearGradient :id="`${uid}-shine`" x1="14" y1="8" x2="46" y2="34" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.2" />
        <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="60" height="60" rx="16" :fill="`url(#${uid}-bg)`" />
    <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="15.25" stroke="#ffffff" stroke-opacity="0.14" stroke-width="1.5" />
    <path d="M10 16C10 10.477 14.477 6 20 6H44C49.523 6 54 10.477 54 16V19C43 25 21 25 10 19V16Z" :fill="`url(#${uid}-shine)`" />
    <path d="M16 39.5C16 26.245 26.745 15.5 40 15.5" stroke="#7695ff" stroke-opacity="0.28" stroke-width="2.2" stroke-linecap="round" />
    <path d="M17.5 47L32 16.5L46.5 47" :stroke="`url(#${uid}-route)`" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M23.5 36.5H40.5" stroke="#ffffff" stroke-opacity="0.92" stroke-width="3.6" stroke-linecap="round" />
    <circle cx="32" cy="16.5" r="4.2" fill="#34d399" />
    <circle cx="32" cy="16.5" r="7.5" stroke="#34d399" stroke-opacity="0.34" stroke-width="1.5" />
    <circle cx="17.5" cy="47" r="3" fill="#8faaff" />
    <circle cx="46.5" cy="47" r="3" fill="#34d399" />
  </svg>
</template>

<script setup>
import { useId } from 'vue';

defineProps({
  size: {
    type: [Number, String],
    default: 36
  }
});

const uid = useId();
</script>

<style scoped>
.brand-svg {
  display: block;
  flex-shrink: 0;
}
</style>
