/**
 * src/web/css.d.ts —— 浏览器侧 CSS 模块导入类型声明（供 main.tsx 导入样式表时通过 tsc）
 */

declare module '*.css' {
  const styles: Record<string, string>
  export default styles
}
