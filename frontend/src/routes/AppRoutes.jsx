import { Route, Routes } from 'react-router-dom'
import AdminLayout from '../admin/components/AdminLayout'
import About from '../pages/About'
import Account from '../pages/Account'
import AdminCategories from '../pages/AdminCategories'
import AdminOrderDetail from '../pages/AdminOrderDetail'
import AdminOrders from '../pages/AdminOrders'
import AdminProducts from '../pages/AdminProducts'
import AdminCustomRequestDetail from '../pages/AdminCustomRequestDetail'
import AdminCustomRequests from '../pages/AdminCustomRequests'
import AdminCustomers from '../pages/AdminCustomers'
import AdminDashboard from '../pages/AdminDashboard'
import AdminAiImageTest from '../pages/AdminAiImageTest'
import AdminVouchers from '../pages/AdminVouchers'
import Cart from '../pages/Cart'
import Checkout from '../pages/Checkout'
import CustomRequest from '../pages/CustomRequest'
import CustomRequestDetail from '../pages/CustomRequestDetail'
import Favorites from '../pages/Favorites'
import ForgotPassword from '../pages/ForgotPassword'
import Home from '../pages/Home'
import Login from '../pages/Login'
import MyCustomRequests from '../pages/MyCustomRequests'
import Notifications from '../pages/Notifications'
import Offers from '../pages/Offers'
import OrderDetail from '../pages/OrderDetail'
import Orders from '../pages/Orders'
import ProductDetail from '../pages/ProductDetail'
import Products from '../pages/Products'
import Register from '../pages/Register'

function AppRoutes() {
  return (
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
  )
}

export default AppRoutes

