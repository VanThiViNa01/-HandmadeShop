import { Link } from 'react-router-dom'

const storyImages = [
  '/images/about-hero-handmade.png',
  '/images/about-yarn-shelf.png',
  '/images/about-crochet-stitches.png',
  '/images/about-finished-products.png',
  '/images/home-hero-len.png',
  '/images/about-story-main-new.png',
]

const craftSteps = [
  ['01', 'Chọn màu', 'Chọn màu sắc và chất liệu phù hợp với ý tưởng của bạn.', '/images/about-process-01-new.png'],
  ['02', 'Từng mũi móc', 'Chậm rãi tạo nên từng chi tiết nhỏ bằng đôi tay.', '/images/about-process-02-new.png'],
  ['03', 'Hoàn thiện', 'Một món đồ nhỏ được kiểm tra, gói lại và gửi đến bạn.', '/images/about-process-03-new.png'],
]

const customOptions = [
  ['Màu sắc', 'Gam màu bạn thích'],
  ['Kích thước', 'Cỡ dáng bạn mong muốn'],
  ['Hình mẫu', 'Ảnh hoặc ý tưởng tham khảo'],
]

const galleryImages = [
  ['/images/about-gallery-01.png', 'Thú len nhỏ trong giỏ mây'],
  ['/images/about-gallery-02.png', 'Những bó hoa len nhiều màu'],
  ['/images/about-gallery-03.png', 'Túi hoa len pastel'],
  ['/images/about-gallery-04.png', 'Cuộn len nhiều màu'],
]

function About() {
  return (
    <main className="about-creative-page">
      <section className="about-creative-hero">
        <div className="container">
          <nav className="about-breadcrumb" aria-label="breadcrumb">
            <Link to="/">Trang chủ</Link>
            <span>/</span>
            <strong>Về Len Nhà Mình</strong>
          </nav>

          <div className="about-creative-hero-copy">
            <span>Về Len Nhà Mình ♡</span>
            <h1>
              Một cuộn len.
              <br />
              Một chút kiên nhẫn.
              <br />
              Và rất nhiều yêu thương.
            </h1>
            <p>
              Chúng mình tạo nên những món đồ nhỏ để lưu giữ những niềm vui thật lớn.
            </p>
            <a href="#about-story">Câu chuyện của chúng mình ↓</a>
          </div>

          <div className="about-hero-collage" aria-label="Hình ảnh handmade của Len Nhà Mình">
            <img className="about-collage-small left" src={storyImages[1]} alt="Góc len handmade" />
            <img className="about-collage-main" src={storyImages[0]} alt="Sản phẩm handmade" />
            <img className="about-collage-small right" src={storyImages[4]} alt="Sản phẩm len nhỏ" />
          </div>
          <p className="about-hero-signature">handmade with love ♡</p>
        </div>
      </section>

      <section className="about-thread-story" id="about-story">
        <div className="container about-thread-grid">
          <div className="about-thread-copy">
            <span>01</span>
            <h2>Mọi thứ bắt đầu từ một cuộn len...</h2>
            <p>
              Từ niềm yêu thích những món đồ nhỏ xinh, chúng mình mong muốn
              tạo nên những sản phẩm handmade gần gũi, có thể được tùy chỉnh
              để mỗi món đồ đều mang một dấu ấn riêng.
            </p>
          </div>
          <div className="about-thread-line" aria-hidden="true">
            <span>✦</span>
          </div>
          <img src={storyImages[5]} alt="Góc len và dụng cụ handmade" />
        </div>
      </section>

      <section className="about-zigzag-process">
        <div className="container">
          <div className="about-creative-head">
            <span>02 / Hành trình handmade</span>
            <h2>Từ ý tưởng đến một món đồ ♡</h2>
          </div>
          <div className="about-zigzag-list">
            {craftSteps.map(([number, title, description, image]) => (
              <article className="about-zigzag-item" key={number}>
                <img src={image} alt={title} />
                <div>
                  <strong>{number}</strong>
                  <h3>{title}</h3>
                  <p>{description}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="about-quote-block">
        <div className="container">
          <div className="about-quote-panel">
            <span>♡</span>
            <h2>“Handmade không cần phải hoàn hảo giống nhau.”</h2>
            <p>Chính những khác biệt nhỏ làm mỗi món đồ trở nên riêng biệt.</p>
          </div>
        </div>
      </section>

      <section className="about-custom-flow">
        <div className="container">
          <div className="about-custom-flow-copy">
            <span>03 / Đặt làm riêng</span>
            <h2>Bạn nghĩ, chúng mình làm. ♡</h2>
            <p>
              Có một món đồ bạn muốn nhưng chưa tìm thấy ở đâu?
              Hãy gửi cho chúng mình ý tưởng của bạn.
            </p>
          </div>

          <div className="about-custom-map">
            <div className="about-custom-options">
              {customOptions.map(([title, description]) => (
                <article key={title}>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </article>
              ))}
            </div>
            <div className="about-custom-result">
              <span>→</span>
              <strong>Món đồ của bạn</strong>
              <small>mềm mại, riêng biệt, làm bằng tay</small>
            </div>
          </div>
          <Link to="/custom-request">Gửi ý tưởng của bạn →</Link>
        </div>
      </section>

      <section className="about-imperfect">
        <div className="container about-imperfect-grid">
          <img src={storyImages[1]} alt="Cận cảnh chất liệu len" />
          <div>
            <span>04 / Một chút không hoàn hảo</span>
            <h2>Mỗi món đồ có thể khác nhau một chút.</h2>
            <p>
              Vì được làm bằng tay, từng sản phẩm có thể có những khác biệt nhỏ.
              Và đó cũng chính là điều làm chúng trở nên đặc biệt.
            </p>
          </div>
        </div>
      </section>

      <section className="about-scrapbook-gallery">
        <div className="container">
          <div className="about-creative-head">
            <span>05 / Góc nhỏ handmade</span>
            <h2>Nhà len qua những khung hình ♡</h2>
          </div>
          <div className="about-scrapbook-grid">
            {galleryImages.map(([image, alt]) => (
              <img src={image} alt={alt} key={image} />
            ))}
          </div>
          <p>small things, made with love.</p>
        </div>
      </section>

      <section className="about-thank-you">
        <div className="container">
          <span>♡</span>
          <h2>Cảm ơn bạn đã ghé qua.</h2>
          <p>
            Có thể món đồ tiếp theo sẽ dành cho bạn.
          </p>
          <div className="about-final-actions">
            <Link to="/products">Khám phá sản phẩm</Link>
            <Link to="/custom-request">Đặt một món riêng →</Link>
          </div>
        </div>
      </section>
    </main>
  )
}

export default About







