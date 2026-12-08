import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router-dom'

const AdminLayout = lazy(() => import('../admin/components/AdminLayout'))
const About = lazy(() => import('../pages/About'))
const Account = lazy(() => import('../pages/Account'))
const AdminCategories = lazy(() => import('../pages/AdminCategories'))
const AdminOrderDetail = lazy(() => import('../pages/AdminOrderDetail'))
const AdminOrders = lazy(() => import('../pages/AdminOrders'))
const AdminSepayEvents = lazy(() => import('../pages/AdminSepayEvents'))
const AdminProducts = lazy(() => import('../pages/AdminProducts'))
const AdminCustomRequestDetail = lazy(() => import('../pages/AdminCustomRequestDetail'))
const AdminCustomRequests = lazy(() => import('../pages/AdminCustomRequests'))
const AdminCustomers = lazy(() => import('../pages/AdminCustomers'))
const AdminDashboard = lazy(() => import('../pages/AdminDashboard'))
const AdminAiImageTest = lazy(() => import('../pages/AdminAiImageTest'))
const AdminVouchers = lazy(() => import('../pages/AdminVouchers'))
const Cart = lazy(() => import('../pages/Cart'))
const Checkout = lazy(() => import('../pages/Checkout'))
const CustomRequest = lazy(() => import('../pages/CustomRequest'))
const CustomRequestDetail = lazy(() => import('../pages/CustomRequestDetail'))
const Favorites = lazy(() => import('../pages/Favorites'))
const ForgotPassword = lazy(() => import('../pages/ForgotPassword'))
const Home = lazy(() => import('../pages/Home'))
const Login = lazy(() => import('../pages/Login'))
const MyCustomRequests = lazy(() => import('../pages/MyCustomRequests'))
const Notifications = lazy(() => import('../pages/Notifications'))
const Offers = lazy(() => import('../pages/Offers'))
const OrderDetail = lazy(() => import('../pages/OrderDetail'))
const Orders = lazy(() => import('../pages/Orders'))
const ProductDetail = lazy(() => import('../pages/ProductDetail'))
const Products = lazy(() => import('../pages/Products'))
const Register = lazy(() => import('../pages/Register'))

function AppRoutes() {
  return (
    <Suspense fallback={<div className="route-loading" role="status" aria-live="polite">Đang tải trang…</div>}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/products" element={<Products />} />
        <Route path="/favorites" element={<Favorites />} />
        <Route path="/account" element={<Account />} />
        <Route path="/about" element={<About />} />
        <Route path="/offers" element={<Offers />} />
        <Route path="/products/:id" element={<ProductDetail />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<AdminDashboard />} />
          <Route path="products" element={<AdminProducts />} />
          <Route path="categories" element={<AdminCategories />} />
          <Route path="custom-requests" element={<AdminCustomRequests />} />
          <Route path="custom-requests/:id" element={<AdminCustomRequestDetail />} />
          <Route path="orders" element={<AdminOrders />} />
          <Route path="sepay-events" element={<AdminSepayEvents />} />
          <Route path="orders/:id" element={<AdminOrderDetail />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="ai-image-test" element={<AdminAiImageTest />} />
          <Route path="customers" element={<AdminCustomers />} />
          <Route path="vouchers" element={<AdminVouchers />} />
        </Route>
        <Route path="/login" element={<Login />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/register" element={<Register />} />
        <Route path="/custom-request" element={<CustomRequest />} />
        <Route path="/my-custom-requests" element={<MyCustomRequests />} />
        <Route path="/custom-requests/:id" element={<CustomRequestDetail />} />
        <Route path="/cart" element={<Cart />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/orders/:id" element={<OrderDetail />} />
        <Route path="/notifications" element={<Notifications />} />
      </Routes>
    </Suspense>
  )
}

export default AppRoutes
