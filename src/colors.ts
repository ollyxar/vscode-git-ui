type Color = [number, number, number];

const OLD_TO_NEW: Record<'light' | 'dark', Color[]> = {
  light: [
    [246, 248, 252],
    [221, 233, 249],
    [190, 215, 246],
    [152, 193, 241],
    [111, 168, 234],
  ],
  dark: [
    [35, 38, 43],
    [36, 52, 72],
    [34, 69, 107],
    [32, 85, 146],
    [36, 102, 186],
  ],
};

export function ageColor(age: number, theme: 'light' | 'dark') {
  const colors = OLD_TO_NEW[theme];
  const position = age * (colors.length - 1);
  const index = Math.min(Math.floor(position), colors.length - 2);
  const mix = colors[index].map((from, i) => Math.round(from + (colors[index + 1][i] - from) * (position - index)));
  return `rgb(${mix.join(', ')})`;
}

export function rankByAge(commits: Iterable<{ sha: string; time: number }>) {
  const unique = new Map([...commits].map((commit) => [commit.sha, commit.time]));
  const sorted = [...unique].sort((a, b) => a[1] - b[1]);
  return new Map(sorted.map(([sha], index) => [sha, sorted.length > 1 ? index / (sorted.length - 1) : 1]));
}
