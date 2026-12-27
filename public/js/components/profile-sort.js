export function sortProfileVideos(items, mode = 'latest') {
  const time = (v) => Number(v.repostedAt ?? v.createdAt) || 0;
  return [...items].sort((a, b) => {
    if (mode === 'oldest') return time(a) - time(b) || a.id.localeCompare(b.id);
    if (mode === 'popular') return (Number(b.stats?.views) || 0) - (Number(a.stats?.views) || 0)
      || (Number(b.stats?.likes) || 0) - (Number(a.stats?.likes) || 0)
      || time(b) - time(a) || a.id.localeCompare(b.id);
    return time(b) - time(a) || a.id.localeCompare(b.id);
  });
}
