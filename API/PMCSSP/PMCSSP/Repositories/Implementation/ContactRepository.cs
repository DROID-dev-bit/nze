
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.DomainModels;
using PMCSSP.Models.DTOModels;
using PMCSSP.Repositories.Interface;

namespace PMCSSP.Repositories.Implementation
{
    public class ContactRepository(PMCSSPDbContext context) : IContactRepository
    {
        private readonly PMCSSPDbContext _context = context;

        public async Task<Department> CreateDepartmentAsync(Department department)
        {
            try
            {
                await _context.Departments.AddAsync(department);

                await _context.SaveChangesAsync();

                return department;
            }
            catch
            {
                return null;
            }
        }

        public async Task<Department> GetDepartmentBySerialAsync(int slNo)
        {
            return await _context.Departments
                .AsNoTracking()
                .FirstOrDefaultAsync(d => d.SlNo == slNo);
        }

        public async Task<Department> GetDepartmentByIdAsync(Guid departmentId)
        {
            var department = await _context.Departments
                .FirstOrDefaultAsync(d => d.Id == departmentId);

            return department;
        }

        public async Task<Department> EditDepartmentAsync(int slNo, DepartmentRequest request)
        {
            var department = await _context.Departments
                .FirstOrDefaultAsync(d => d.SlNo == slNo);

            if (department is null)
            {
                return null;
            }

            department.DepartmentName = request.DepartmentName.Trim();
            await _context.SaveChangesAsync();

            return department;
        }

        public async Task<List<Department>> GetDepartmentListAsync()
        {
            return await _context.Departments
                .AsNoTracking()
                .ToListAsync();
        }

        public async Task<bool> DeleteDepartmentsAsync()
        {
            var rowsDeleted = await _context.Departments .ExecuteDeleteAsync();

            return rowsDeleted > 0;
        }
        public async Task<Contact> CreateContactAsync(Contact contact)
        {
            contact.Id = Guid.NewGuid();
            await _context.Contacts.AddAsync(contact);
            await _context.SaveChangesAsync();
            return contact;
        }

        public async Task<List<Contact>> GetContactListAsync()
        {
            return await _context.Contacts .OrderByDescending(c => c.CreatedAt)
                .ToListAsync();
        }

        public async Task<Contact> GetContactByIdAsync(Guid id)
        {
            return await _context.Contacts
                .FirstOrDefaultAsync(c => c.Id == id);
        }

       

        public async Task<bool> DeleteContactAsync(Guid id)
        {
            var existingContact = await _context.Contacts
                .FirstOrDefaultAsync(c => c.Id == id);

            if (existingContact == null)
            {
                return false;
            }

            _context.Contacts.Remove(existingContact);
            await _context.SaveChangesAsync();
            return true;
        }
        public async Task<Contact> UpdateContactAsync(Guid id, ContactRequest contact)
        {
            var entity = await _context.Contacts
                .FirstOrDefaultAsync(c => c.Id == id)
                ?? throw new KeyNotFoundException($"Contact with ID '{id}' was not found.");

            entity.Department = contact.Department.Trim();
            entity.Division = contact.Division.Trim();
            entity.Name = contact.Name.Trim();
            entity.Designation = contact.Designation.Trim();
            entity.ContactNo = contact.ContactNo.Trim();
            entity.EmailId = contact.EmailId.Trim();
            entity.Address = contact.Address;

            await _context.SaveChangesAsync();

            return entity;
        }

    }


}

