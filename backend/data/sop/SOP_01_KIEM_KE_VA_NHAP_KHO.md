department: WAREHOUSE
doc_name: SOP-01 Quy trình Kiểm kê và Nhập kho Hàng hóa

# SOP-01: Quy trình Kiểm kê và Nhập kho Hàng hóa

## 1. Mục đích và Phạm vi
Quy trình này áp dụng cho nhân viên kho tại các kho WH-HCM, WH-BD, WH-DN khi tiếp nhận vật tư từ nhà cung cấp hoặc kiểm kê tồn kho định kỳ.

## 2. Quy trình Nhập kho
1. Kiểm tra phiếu giao hàng và đối chiếu mã SKU, số lượng thực nhận với đơn đặt hàng ERP.
2. Kiểm tra ngoại quan bao bì, tem nhãn và hạn sử dụng của lô hàng (`lot_number`).
3. Dán tem mã vạch nội bộ lên từng kiện hàng bằng máy in tem tại cửa nhập.
4. Cập nhật số lượng nhập vào hệ thống ERP và xếp hàng đúng vị trí kệ quy định.

## 3. Xử lý Hàng Tồn kho Dưới Định mức
1. Khi tồn kho thực tế (`quantity`) thấp hơn định mức tối thiểu (`min_stock_level`), thủ kho phải kiểm tra lại số liệu thực tế trên kệ.
2. Tạo đề xuất mua hàng bổ sung gửi bộ phận thu mua trong vòng 24 giờ.
