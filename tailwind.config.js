// Tailwind の設定（元のファイルで CDN に渡していた設定をそのまま移したもの）
module.exports = {
  content: ['./index.html'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'Hiragino Kaku Gothic ProN', 'Hiragino Sans', 'Meiryo', 'sans-serif'] },
      colors: { sc: { navy: '#112D4E', blue: '#3F72AF', light: '#DBE2EF', white: '#F9F7F7' } },
    },
  },
};
