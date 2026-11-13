import { Link } from 'react-router-dom'
import { STORE_CONTACT } from '../constants/storeContact'

function Footer() {
  return (
    <footer className="site-footer" id="footer-contact">
      <div className="container">
        <div className="row gy-4">
          <div className="col-lg-5">
            <div className="footer-brand">
              <span className="brand-icon yarn-logo">LH</span>
              <div>
                <strong>Len Nhà Mình</strong>
                <small>Handmade with love</small>
              </div>
            </div>
            <p>
              Cửa hàng sản phẩm handmade bằng len, nhận làm thú len, móc khóa,
              hoa len, túi len và quà tặng cá nhân hóa theo yêu cầu.
            </p>
          </div>
          <div className="col-md-4 col-lg-2">
            <h3>Menu</h3>
            <Link to="/">Trang chủ</Link>
            <Link to="/products">Sản phẩm</Link>
            <Link to="/custom-request">Đặt theo yêu cầu</Link>
          </div>
          <div className="col-md-4 col-lg-2">
            <h3>Hỗ trợ</h3>
            <Link to="/login">Đăng nhập</Link>
            <Link to="/register">Đăng ký</Link>
            <Link to="/cart">Giỏ hàng</Link>
          </div>
          <div className="col-md-4 col-lg-3">
            <h3>Liên hệ</h3>
            <p className="footer-contact">Email: {STORE_CONTACT.email}</p>
            <p className="footer-contact">Hotline: {STORE_CONTACT.phone}</p>
            <p className="footer-contact">Nhận tư vấn sản phẩm custom mỗi ngày.</p>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© 2026 Len Handmade.</span>
          <span>Sản phẩm len thủ công, làm riêng theo yêu cầu.</span>
        </div>
      </div>
    </footer>
  )
}

export default Footer
