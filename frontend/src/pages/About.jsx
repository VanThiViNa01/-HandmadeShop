import { Link } from 'react-router-dom'

const storyImages = [
  '/images/about-hero-handmade.webp',
  '/images/about-yarn-shelf.webp',
  '/images/about-crochet-stitches.webp',
  '/images/about-finished-products.webp',
  '/images/home-hero-len.webp',
  '/images/about-story-main-new.webp',
]

const craftSteps = [
  ['01', 'Chọn màu & chất liệu', 'Lựa chọn từng sợi len và gam màu phù hợp với ý tưởng của bạn.', '/images/about-process-01-new.webp'],
  ['02', 'Tỉ mỉ từng mũi móc', 'Kiên nhẫn tạo nên từng chi tiết nhỏ bằng đôi tay.', '/images/about-process-02-new.webp'],
  ['03', 'Hoàn thiện & gửi trao', 'Chăm chút, kiểm tra và gói ghém món quà trước khi gửi đến bạn.', '/images/about-process-03-new.webp'],
]

const customIdeas = [
  { title: 'Màu sắc', description: 'Gam màu bạn yêu thích', icon: 'palette', colors: ['#DDA9A1', '#E9D8A6', '#AFC2A4', '#A8C5C8', '#C5B3D3'] },
  { title: 'Kích thước', description: 'Vừa vặn theo mong muốn', icon: 'ruler' },
  { title: 'Hình mẫu', description: 'Hình ảnh hoặc ý tưởng riêng', icon: 'image' },
]

const galleryImages = [
  ['/images/about-album-01.webp', 'Ba chú gấu len handmade', 'Những người bạn nhỏ.'],
  ['/images/about-album-02.webp', 'Những cuộn len và thú móc mini', 'Đáng yêu từ từng mũi móc.'],
  ['/images/about-album-03.webp', 'Những chiếc bánh kem bằng len', 'Một chút ngọt ngào.'],
  ['/images/about-album-04.webp', 'Giỏ hoa tulip len nhiều màu', 'Gửi trao yêu thương.'],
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
          <img src={storyImages[5]} alt="Góc len và dụng cụ handmade" loading="lazy" decoding="async" />
        </div>
      </section>

      <section className="about-zigzag-process about-process-editorial">
        <div className="container">
          <div className="about-creative-head about-process-heading">
            <span>02 / HÀNH TRÌNH HANDMADE</span>
            <h2>Từ ý tưởng đến những điều đáng yêu.</h2>
            <p>Mỗi món đồ đều trải qua một hành trình nhỏ đầy tâm huyết.</p>
          </div>
          <div className="about-zigzag-list about-process-grid">
            {craftSteps.map(([number, title, description, image]) => (
              <article className="about-zigzag-item about-process-step" key={number}>
                <div className="about-process-image">
                  <img src={image} alt={title} loading="lazy" decoding="async" />
                </div>
                <div className="about-process-step-copy">
                  <div className="about-process-number">
                    <span>{number}</span>
                    <i aria-hidden="true" />
                  </div>
                  <h3>{title}</h3>
                  <p>{description}</p>
                </div>
              </article>
            ))}
          </div>
          <div className="about-process-signoff" aria-label="Từng mũi len nhỏ, gửi gắm thật nhiều yêu thương">
            <div className="about-process-flourish" aria-hidden="true">
              <span />
              <svg viewBox="0 0 24 24"><path d="M20.8 8.8c0 5.1-8.8 10-8.8 10s-8.8-4.9-8.8-10A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z" /></svg>
              <span />
            </div>
            <p>Từng mũi len nhỏ, gửi gắm thật nhiều yêu thương.</p>
          </div>
        </div>
      </section>

      <section className="about-quote-block" aria-label="Thông điệp thương hiệu">
        <div className="container">
          <div className="about-quote-panel">
            <svg className="about-quote-mark" viewBox="0 0 48 36" aria-hidden="true">
              <path d="M19 4C9 6 4 14 4 25v7h16V17h-7c1-4 3-6 7-8L19 4Zm22 0C31 6 26 14 26 25v7h16V17h-7c1-4 3-6 7-8l-1-5Z" />
            </svg>
            <span className="about-quote-eyebrow">GỬI BẠN, TỪ LEN NHÀ MÌNH</span>
            <h2>
              Handmade không cần phải
              <br />
              hoàn hảo giống nhau.
            </h2>
            <p className="about-quote-letter-copy">
              Bởi mỗi món đồ đều có một câu chuyện riêng, được tạo nên từ đôi tay và những tình cảm chân thành nhất.
            </p>
            <p className="about-quote-signature">Len Nhà Mình</p>
            <svg className="about-quote-signature-mark" viewBox="0 0 150 28" aria-hidden="true">
              <path className="about-quote-signature-line" d="M8 12c25 7 52 7 78 0 12-3 20-3 28 0" />
              <path className="about-quote-signature-heart" d="M132 9c-4-6-12 0 0 11 12-11 4-17 0-11Z" />
            </svg>
          </div>
        </div>
      </section>
      <section className="about-custom-flow">
        <div className="container">
          <header className="about-custom-flow-heading">
            <span>03 / ĐẶT LÀM RIÊNG</span>
            <h2>Ý tưởng của bạn, đôi tay của chúng mình.</h2>
            <p>Tạo nên món đồ handmade mang dấu ấn của riêng bạn.</p>
          </header>

          <div className="about-custom-flow-grid">
            <div className="about-custom-idea-panel">
              <div className="about-custom-panel-heading">
                <span>01</span>
                <h3>Ý TƯỞNG CỦA BẠN</h3>
              </div>
              <div className="about-custom-idea-list">
                {customIdeas.map((idea) => (
                  <article className="about-custom-idea-row" key={idea.title}>
                    <span className="about-custom-idea-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        {idea.icon === 'palette' && (
                          <>
                            <path d="M12 3a9 9 0 1 0 0 18h1.4a2 2 0 0 0 1.5-3.3 1.7 1.7 0 0 1 1.3-2.8H18a3 3 0 0 0 3-3c0-5-4-8.9-9-8.9Z" />
                            <circle cx="7.5" cy="11" r="1" />
                            <circle cx="10" cy="7.5" r="1" />
                            <circle cx="14" cy="7.5" r="1" />
                            <circle cx="17" cy="10.5" r="1" />
                          </>
                        )}
                        {idea.icon === 'ruler' && (
                          <>
                            <path d="m4 16.5 12.5-12.5L20 7.5 7.5 20 4 16.5Z" />
                            <path d="m10 10 2 2m1-5 2 2m-6 6 2 2" />
                          </>
                        )}
                        {idea.icon === 'image' && (
                          <>
                            <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
                            <circle cx="9" cy="9" r="1.5" />
                            <path d="m5 17 4.5-4 3 2.5 2.5-2 4 3.5" />
                          </>
                        )}
                      </svg>
                    </span>
                    <div className="about-custom-idea-copy">
                      <h4>{idea.title}</h4>
                      <p>{idea.description}</p>
                      {idea.colors && (
                        <div className="about-custom-color-dots" aria-hidden="true">
                          {idea.colors.map((color) => <span key={color} style={{ backgroundColor: color }} />)}
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </div>

            <div className="about-custom-product-panel">
              <div className="about-custom-panel-heading">
                <span>02</span>
                <h3>THÀNH PHẨM</h3>
              </div>
              <div className="about-custom-product-image">
                <img
                  src="/images/about-gallery-03.webp"
                  alt="Túi hoa len handmade nhiều màu"
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className="about-custom-product-copy">
                <h3>Dành riêng cho bạn.</h3>
                <p>Độc đáo <span>·</span> Tỉ mỉ <span>·</span> Đầy yêu thương.</p>
              </div>
            </div>
          </div>

          <div className="about-custom-flow-action">
            <Link to="/custom-request">
              Bắt đầu ý tưởng của bạn
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 10h12m-5-5 5 5-5 5" /></svg>
            </Link>
            <small>Một ý tưởng nhỏ, một món quà đặc biệt.</small>
          </div>
        </div>
      </section>
      <section className="about-imperfect">
        <div className="container about-imperfect-grid">
          <figure className="about-imperfect-visual">
            <div className="about-imperfect-frame">
              <img src="/images/about-workspace-details.webp" alt="Giỏ len màu pastel, kim móc và mẫu len đang đan" loading="lazy" decoding="async" />
            </div>
            <figcaption>Nơi những ý tưởng nhỏ bắt đầu.</figcaption>
          </figure>

          <div className="about-imperfect-copy">
            <span className="about-imperfect-kicker">04 / GÓC NHỎ NHÀ LEN</span>
            <span className="about-imperfect-rule" aria-hidden="true" />
            <h2>Từng sợi len, từng chút yêu thương.</h2>
            <p>
              Từ những cuộn len nhỏ, chúng mình tỉ mỉ tạo nên những món quà mang dấu ấn riêng.
            </p>

            <div className="about-imperfect-values">
              <div className="about-imperfect-value">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4.5 7v5.5c0 4.3 3.1 7.2 7.5 8.5 4.4-1.3 7.5-4.2 7.5-8.5V7L12 3Z" /><path d="m8.5 12 2.2 2.2 4.8-5" /></svg>
                <span>Nguyên liệu chọn lọc.</span>
              </div>
              <div className="about-imperfect-value">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19 19 5M7.5 16.5l-2-2m5-1-2-2m5-1-2-2m5-1-2-2" /><path d="M4 20h4" /></svg>
                <span>Chăm chút từng chi tiết.</span>
              </div>
              <div className="about-imperfect-value">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.8c0 5.1-8.8 10-8.8 10s-8.8-4.9-8.8-10A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z" /></svg>
                <span>Gửi gắm yêu thương.</span>
              </div>
            </div>

            <p className="about-imperfect-signoff">Made by hand, made with love.</p>
          </div>
        </div>
      </section>

      <section className="about-scrapbook-gallery">
        <div className="container">
          <div className="about-creative-head">
            <span>05 / ALBUM NHÀ LEN</span>
            <h2>Những điều nhỏ bé, thật nhiều yêu thương.</h2>
            <p className="about-gallery-intro">Một góc nhỏ lưu giữ những sắc màu và niềm vui từ len.</p>
          </div>
          <div className="about-scrapbook-grid">
            {galleryImages.map(([image, alt, caption], index) => (
              <figure className={`about-gallery-item about-gallery-item-${index + 1}`} key={image}>
                <div className="about-gallery-image-wrap">
                  <img src={image} alt={alt} loading="lazy" decoding="async" />
                </div>
                <figcaption>
                  <span className="about-gallery-item-number">{String(index + 1).padStart(2, '0')}</span>
                  <span>{caption}</span>
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="about-gallery-signoff" aria-label="Small things, made with love">
            <div className="about-gallery-flourish" aria-hidden="true">
              <span />
              <svg viewBox="0 0 24 24"><path d="M20.8 8.8c0 5.1-8.8 10-8.8 10s-8.8-4.9-8.8-10A4.7 4.7 0 0 1 12 6.1a4.7 4.7 0 0 1 8.8 2.7Z" /></svg>
              <span />
            </div>
            <p>Small things, made with love.</p>
          </div>
        </div>
      </section>

      <section className="about-thank-you about-editorial-cta">
        <div className="container about-editorial-cta-panel">
          <svg className="about-editorial-cta-yarn" viewBox="0 0 96 44" aria-hidden="true">
            <path d="M5 25c8-12 16-12 24 0s16 12 24 0 16-12 24 0 10 12 14 4" />
            <path d="M48 8c-3.5-5-11-1-8 5 1.5 3 8 8 8 8s6.5-5 8-8c3-6-4.5-10-8-5Z" />
          </svg>
          <span className="about-editorial-cta-eyebrow">HẸN GẶP BẠN TẠI NHÀ LEN</span>
          <h2>
            <span>Món đồ tiếp theo,</span>
            <em>có thể là dành riêng cho bạn.</em>
          </h2>
          <p className="about-editorial-cta-copy">
            Nhà Len luôn sẵn sàng lắng nghe và biến ý tưởng của bạn thành những món quà đặc biệt.
          </p>
          <div className="about-final-actions">
            <Link className="about-cta-primary" to="/custom-request">Đặt làm riêng →</Link>
            <Link className="about-cta-secondary" to="/products">Khám phá sản phẩm</Link>
          </div>
          <p className="about-editorial-cta-signoff">Thương mến, Len Nhà Mình.</p>
        </div>
      </section>
    </main>
  )
}

export default About







