// The mode with no effort: the hero itself, on its trunk ("Focus on the hero"; katy-rpc 1.26.22). katy called it `main`,
// after the trunk branch, before; `main` stays an alias wherever a mode is given or read (`katy:effort main`, an app's
// `effort-switch`, markers, brains and state paths an older katy wrote), and every answer carries `hero`.

/** The mode with no effort's name, and its brain's key: never an effort's name. */
export const HERO_MODE = "hero";
/** Its old name, still accepted wherever a mode is given or read. */
export const OLD_HERO_MODE = "main";

/** Whether `name` names the mode with no effort: `hero`, or its old name `main`. */
export const isHeroMode = (name: unknown): boolean => name === HERO_MODE || name === OLD_HERO_MODE;

/** A mode or effort name as katy answers it: the old `main` is `hero`, anything else as given. */
export function heroModeName<T extends string | null | undefined>(name: T): T {
	return (name === OLD_HERO_MODE ? HERO_MODE : name) as T;
}
