using PMCSSP.Models.DomainModels;
using PMCSSP.Models.DTOModels;

namespace PMCSSP.Repositories.Interface
{
    public interface IContactRepository
    {
        Task<Department> CreateDepartmentAsync(Department department);

        Task<Department> GetDepartmentBySerialAsync(int slNo);

        Task<Department> EditDepartmentAsync(int slNo, DepartmentRequest request);

        Task<Department> GetDepartmentByIdAsync(Guid departmentId);

        Task<List<Department>> GetDepartmentListAsync();

        Task<bool> DeleteDepartmentsAsync();

        Task<Contact> CreateContactAsync(Contact contact);
        Task<List<Contact>> GetContactListAsync();
        Task<Contact> GetContactByIdAsync(Guid id);
        Task<Contact> UpdateContactAsync(Guid id, ContactRequest contact);
        Task<bool> DeleteContactAsync(Guid id);
    }
}
