import mark from '../assets/mark.svg'
import './title-bar.css'

export default function TitleBar({ children }) {
  return (
    <header
      className="titleBar"
      aria-label="窗口标题栏"
      data-mac={navigator.platform.startsWith('Mac')}
    >
      <div className="titleBrand">
        <img src={mark} width="22" height="22" alt="" draggable="false" />
        Align
      </div>
      {children}
    </header>
  )
}
