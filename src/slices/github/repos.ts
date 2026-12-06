// How Quay matches GitHub repositories: by `owner/name` without case, as GitHub does.

/** `repo` as a key that matches every spelling GitHub accepts for it; null, a link ref's own repository, keys as "". */
export const repoKey = (repo: string | null): string => (repo ?? "").toLowerCase();

/** Whether `a` and `b` name the same repository, without case as GitHub matches them; null matches only null. */
export const sameRepo = (a: string | null, b: string | null): boolean => repoKey(a) === repoKey(b);
