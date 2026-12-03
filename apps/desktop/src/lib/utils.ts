import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * 合并条件类名，并消解互相冲突的 Tailwind CSS 工具类。
 *
 * @param inputs 条件类名、数组或对象。
 * @returns 可直接传给 `className` 的类名字符串。
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
